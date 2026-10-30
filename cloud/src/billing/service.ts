import { authenticate, access, level } from '../auth.ts'
import { Fault, hash, id, json, reply, requireValue } from '../http.ts'
import type { Actor, Env } from '../types.ts'
import {
  BillingConfigFault,
  config,
  object,
  paddleId,
  PaddleApi,
  parseNotification,
  pinEnvironment,
  PLAN_KEYS,
  providerClass,
  ProviderFault,
  planKey,
  planOf,
  subscription,
  tierOf,
  type Config,
  type PlanKey,
  type Data,
  type Fetcher,
  type Notification,
  verifySignature,
} from './paddle.ts'

interface Binding {
  account_id: string
  environment: string
  customer_id: string | null
  current_subscription_id: string | null
}
interface Checkout {
  id: string
  account_id: string
  environment: string
  price_id: string
  transaction_id: string | null
  state: string
}
interface Stored {
  id: string
  account_id: string
  customer_id: string
  checkout_id: string
  price_id: string
  plan: string
  tier: string
  status: string
  period_end: number
  provider_version: number
  state_hash: string
  cancel_at_end: number
  updated_at: number
}
// Creating a transaction is a write that also prices the items, so it gets more
// time than reads (4 s). Paddle publishes no latency figure; a cut-off that is too
// short turns a slow success into an "uncertain" intent that blocks retries. The
// worst case (4 s price read + 10 s create + D1) stays inside the desktop's 30 s.
export const CREATE_TIMEOUT_MS = 10000
// An event whose Paddle resource is missing is ignored only after three
// consecutive 404s, each at least this far apart (so at least 30 minutes in all),
// never on the first 404: a resource can briefly lag behind its webhook.
export const NOT_FOUND_SPACING_MS = 15 * 60000
export const NOT_FOUND_LIMIT = 3

export class BillingService {
  readonly c: Config
  readonly paddle: PaddleApi
  // Fixed-field events only (never a body, ID, token or message).
  log: (entry: Record<string, string>) => void = console.warn
  // The Paddle call a preview or plan change is on, for its billing_change event.
  private stage = 'none'
  // F33: the Paddle code that made an upgrade fall back to next-period billing.
  private fallback: string | null = null
  private env: Env
  constructor(env: Env, fetcher?: Fetcher) {
    this.env = env
    this.c = config(env)
    this.paddle = new PaddleApi(this.c, fetcher)
  }
  async init(): Promise<void> {
    await pinEnvironment(this.env, this.c)
  }
  async binding(account: string): Promise<Binding> {
    await this.init()
    await this.env.DB.prepare(
      'INSERT INTO billing_accounts(account_id,environment) VALUES(?,?) ON CONFLICT(account_id) DO NOTHING',
    )
      .bind(account, this.c.mode)
      .run()
    const row = await this.env.DB.prepare(
      'SELECT * FROM billing_accounts WHERE account_id=?',
    )
      .bind(account)
      .first<Binding>()
    requireValue(
      row?.environment === this.c.mode,
      'billing_environment_mismatch',
      503,
    )
    return row
  }
  async current(account: string): Promise<Stored | null> {
    return this.env.DB.prepare(
      'SELECT s.* FROM billing_subscriptions s JOIN billing_accounts b ON b.current_subscription_id=s.id WHERE b.account_id=? AND b.environment=?',
    )
      .bind(account, this.c.mode)
      .first<Stored>()
  }
  async pending(account: string): Promise<Checkout | null> {
    return this.env.DB.prepare(
      "SELECT * FROM billing_checkouts WHERE account_id=? AND state IN ('creating','open','uncertain')",
    )
      .bind(account)
      .first<Checkout>()
  }
  async locked<T>(account: string, work: () => Promise<T>): Promise<T> {
    await this.binding(account)
    const token = crypto.randomUUID()
    const result = await this.env.DB.prepare(
      'UPDATE billing_accounts SET lock_token=?,lock_until=? WHERE account_id=? AND lock_until<?',
    )
      .bind(token, Date.now() + 120000, account, Date.now())
      .run()
    requireValue(result.meta.changes === 1, 'billing_busy', 409)
    try {
      return await work()
    } finally {
      await this.env.DB.prepare(
        'UPDATE billing_accounts SET lock_token=NULL,lock_until=0 WHERE account_id=? AND lock_token=?',
      )
        .bind(account, token)
        .run()
    }
  }
  async status(account: string): Promise<Data> {
    const s = await this.current(account),
      pending = await this.pending(account)
    return {
      provider: 'paddle',
      environment: this.c.mode,
      configured: true,
      plan: !s
        ? 'free'
        : s.tier === 'unsupported' || s.plan === 'unsupported'
          ? 'unsupported'
          : `${s.tier}_${s.plan}`,
      tier: s?.tier ?? null,
      status: s?.status ?? 'free',
      periodEnd: s?.period_end ?? null,
      cancelAtEnd: !!s?.cancel_at_end,
      subscriptionReference: s?.id ?? null,
      lastUpdated: s?.updated_at ?? null,
      pendingCheckout: pending?.state ?? null,
    }
  }
  async plans(): Promise<Data[]> {
    return Promise.all(PLAN_KEYS.map((key) => this.paddle.price(key)))
  }
  // One billing_checkout event per attempt: result, class, status, paddle_code and
  // duration_ms of the Paddle create call, plus a fixed reason code on failure.
  async checkout(actor: Actor, requested: unknown): Promise<Data> {
    const plan = planKey(requested)
    const event: Record<string, string> = {
      event: 'billing_checkout',
      result: 'failed',
      class: 'none',
    }
    try {
      return await this.attempt(actor, plan, event)
    } catch (error) {
      event.reason =
        error instanceof BillingConfigFault
          ? error.reason
          : error instanceof Fault &&
              /^(billing|account)_[a-z_]{1,48}$/.test(error.code)
            ? error.code
            : 'other'
      throw error
    } finally {
      this.log(event)
    }
  }
  private async attempt(
    actor: Actor,
    plan: PlanKey,
    event: Record<string, string>,
  ): Promise<Data> {
    return this.locked(actor.account.id, async () => {
      requireValue(
        actor.account.status === 'active',
        'account_unavailable',
        403,
      )
      const existing = await this.current(actor.account.id)
      requireValue(
        !existing || existing.status === 'canceled',
        'billing_subscription_exists',
        409,
      )
      const intent = await this.pending(actor.account.id)
      if (intent) {
        // Until it is reused, an earlier intent blocks this attempt.
        event.result = 'blocked'
        requireValue(intent.transaction_id, 'billing_checkout_uncertain', 409)
        requireValue(
          intent.price_id === this.c.prices[plan],
          'billing_checkout_already_pending',
          409,
        )
        const transaction = await this.paddle.data(
          `/transactions/${intent.transaction_id}`,
        )
        requireValue(
          ['draft', 'ready'].includes(String(transaction.status)),
          'billing_activation_pending',
          409,
        )
        event.result = 'reused'
        return this.checkoutLink(intent.transaction_id)
      }
      await this.paddle.price(plan)
      const binding = await this.binding(actor.account.id),
        intentId = crypto.randomUUID(),
        price = this.c.prices[plan]
      await this.env.DB.prepare(
        "INSERT INTO billing_checkouts(id,account_id,environment,price_id,state,created_at) VALUES(?,?,?,?,'creating',?)",
      )
        .bind(intentId, actor.account.id, this.c.mode, price, Date.now())
        .run()
      const started = Date.now()
      let transactionId: string
      try {
        const transaction = await this.paddle.data(
          '/transactions',
          'POST',
          {
            items: [{ price_id: price, quantity: 1 }],
            collection_mode: 'automatic',
            custom_data: {
              shadow_checkout: intentId,
              shadow_environment: this.c.mode,
            },
            // null = the account's default payment link. Paddle rejects a per-
            // transaction URL whose domain is not approved, even in sandbox
            // (transaction_checkout_url_domain_is_not_approved, seen 2026-10-27).
            // The desktop still opens the configured, validated checkout page.
            checkout: { url: null },
            ...(binding.customer_id
              ? { customer_id: binding.customer_id }
              : {}),
          },
          CREATE_TIMEOUT_MS,
        )
        transactionId = paddleId(transaction.id, 'txn')
      } catch (error) {
        event.duration_ms = String(Date.now() - started)
        Object.assign(event, createOutcome(error, this.paddle.lastStatus))
        // Only a definite rejection proves Paddle created nothing, so only then is
        // the intent closed (canceled) and a retry allowed. Anything else may have
        // created a transaction and stays uncertain until it is reconciled.
        const rejected = event.class === 'rejected'
        await this.env.DB.prepare(
          "UPDATE billing_checkouts SET state=? WHERE id=? AND state='creating'",
        )
          .bind(rejected ? 'canceled' : 'uncertain', intentId)
          .run()
        event.result = rejected ? 'rejected' : 'uncertain'
        throw rejected
          ? new Fault('billing_checkout_rejected', 502)
          : new Fault('billing_checkout_uncertain', 503)
      }
      event.duration_ms = String(Date.now() - started)
      event.class = 'ok'
      event.status = String(this.paddle.lastStatus)
      event.paddle_code = 'none'
      try {
        await this.env.DB.prepare(
          "UPDATE billing_checkouts SET transaction_id=?,state='open' WHERE id=? AND state='creating'",
        )
          .bind(transactionId, intentId)
          .run()
      } catch {
        // Paddle created the transaction but it could not be recorded.
        event.result = 'uncertain'
        await this.env.DB.prepare(
          "UPDATE billing_checkouts SET state='uncertain' WHERE id=? AND state='creating'",
        )
          .bind(intentId)
          .run()
        throw new Fault('billing_checkout_uncertain', 503)
      }
      event.result = 'created'
      return this.checkoutLink(transactionId)
    })
  }
  checkoutLink(transaction: string): Data {
    const url = new URL(this.c.checkout)
    url.searchParams.set('_ptxn', paddleId(transaction, 'txn'))
    return {
      url: url.href,
      environment: this.c.mode,
      transactionReference: transaction,
    }
  }
  // One billing_webhook event per delivery: result (stored, duplicate, ignored,
  // review, id_conflict or rejected), an allowlisted event type and a fixed reason.
  async receive(request: Request): Promise<Response> {
    await this.init()
    const entry: Record<string, string> = {
      event: 'billing_webhook',
      result: 'rejected',
      event_type: 'unknown',
    }
    try {
      return await this.accept(request, entry)
    } catch (error) {
      entry.reason =
        error instanceof Fault && /^billing_[a-z_]{1,48}$/.test(error.code)
          ? error.code
          : 'other'
      throw error
    } finally {
      this.log(entry)
    }
  }
  private async accept(
    request: Request,
    entry: Record<string, string>,
  ): Promise<Response> {
    const raw = await verifySignature(request, this.c)
    const parsed = parseNotification(raw)
    if ('reason' in parsed) {
      if (parsed.eventType) entry.event_type = parsed.eventType
      return this.review(
        raw,
        parsed.eventId,
        parsed.eventType,
        parsed.reason,
        entry,
      )
    }
    const n = parsed.notification
    entry.event_type = n.type
    const supported = [
      'subscription.created',
      'subscription.activated',
      'subscription.updated',
      'subscription.canceled',
      'subscription.past_due',
      'subscription.paused',
      'subscription.resumed',
      'subscription.trialing',
      'transaction.completed',
      'transaction.paid',
      'transaction.payment_failed',
      'transaction.past_due',
    ]
    if (!supported.includes(n.type)) {
      entry.result = 'ignored'
      return reply({ accepted: true, ignored: true })
    }
    const resource = n.type.startsWith('subscription.') ? 'sub' : 'txn'
    if (
      typeof n.data.id !== 'string' ||
      !new RegExp(`^${resource}_[a-z0-9]{26}$`).test(n.data.id)
    )
      return this.review(raw, n.id, n.type, 'resource_id_invalid', entry)
    const providerId = n.data.id
    const linked = checkoutIntent(n.data)
    if (!linked)
      return this.review(raw, n.id, n.type, 'checkout_id_invalid', entry)
    const { custom, checkout } = linked
    if (custom.shadow_environment !== undefined)
      requireValue(
        custom.shadow_environment === this.c.mode,
        'billing_environment_mismatch',
        400,
      )
    // Durable inbox acknowledges quickly; no provider network call on webhook ingress.
    const stored = await this.env.DB.prepare(
      'INSERT INTO billing_events(id,environment,occurred_at,received_at,event_type,provider_id,checkout_id) VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING',
    )
      .bind(
        n.id,
        this.c.mode,
        n.occurred,
        Date.now(),
        n.type,
        providerId,
        checkout,
      )
      .run()
    if (stored.meta.changes === 1) entry.result = 'stored'
    else {
      // Paddle keeps event_id across redeliveries of the same event. A stored row
      // with another type or resource under this ID is a collision, kept for review.
      const existing = await this.env.DB.prepare(
        'SELECT event_type,provider_id FROM billing_events WHERE id=?',
      )
        .bind(n.id)
        .first<{ event_type: string; provider_id: string }>()
      if (
        existing &&
        existing.event_type === n.type &&
        existing.provider_id === providerId
      )
        entry.result = 'duplicate'
      else {
        await this.reviewRow(
          `conflict_${await hash(raw)}`,
          n.type,
          'event_id_conflict',
        )
        entry.result = 'id_conflict'
        entry.reason = 'event_id_conflict'
      }
    }
    return reply({ accepted: true }, 202)
  }
  // A signed but unusable delivery is kept for review and answered 2xx, so Paddle
  // does not retry a payload that can never be applied.
  private async review(
    raw: Uint8Array<ArrayBuffer>,
    eventId: string | null,
    eventType: string | null,
    reason: string,
    entry: Record<string, string>,
  ): Promise<Response> {
    await this.reviewRow(eventId ?? `raw_${await hash(raw)}`, eventType, reason)
    entry.result = 'review'
    entry.reason = reason
    return reply({ accepted: true, review: true }, 202)
  }
  private async reviewRow(
    rowId: string,
    eventType: string | null,
    reason: string,
  ): Promise<void> {
    await this.env.DB.prepare(
      "INSERT INTO billing_events(id,environment,occurred_at,received_at,event_type,provider_id,outcome,error_code) VALUES(?,?,?,?,?,'','review',?) ON CONFLICT(id) DO NOTHING",
    )
      .bind(
        rowId,
        this.c.mode,
        Date.now(),
        Date.now(),
        eventType ?? 'unknown',
        reason,
      )
      .run()
  }
  async resolveSubscription(
    data: Data,
    event: string,
    occurred: number,
  ): Promise<void> {
    const subId = paddleId(data.id, 'sub')
    const known = await this.env.DB.prepare(
      'SELECT * FROM billing_subscriptions WHERE id=? AND environment=?',
    )
      .bind(subId, this.c.mode)
      .first<Stored>()
    const custom = data.custom_data ? object(data.custom_data) : {}
    const checkoutId =
      known?.checkout_id ??
      (typeof custom.shadow_checkout === 'string'
        ? id(custom.shadow_checkout)
        : null)
    requireValue(checkoutId, 'billing_unknown_binding', 409)
    const checkout = await this.env.DB.prepare(
      'SELECT * FROM billing_checkouts WHERE id=? AND environment=?',
    )
      .bind(checkoutId, this.c.mode)
      .first<Checkout>()
    requireValue(checkout?.transaction_id, 'billing_unknown_binding', 409)
    await this.locked(checkout.account_id, async () => {
      const binding = await this.binding(checkout.account_id)
      const current = await this.current(checkout.account_id)
      const previous = await this.env.DB.prepare(
        'SELECT * FROM billing_subscriptions WHERE id=?',
      )
        .bind(subId)
        .first<Stored>()
      const s = await subscription(data, this.c, previous?.period_end ?? 0)
      if (previous && s.version < previous.provider_version) return
      if (previous && s.version === previous.provider_version) {
        requireValue(
          s.digest === previous.state_hash,
          'billing_version_conflict',
          409,
        )
        await this.env.DB.prepare(
          'UPDATE billing_subscriptions SET updated_at=? WHERE id=?',
        )
          .bind(Date.now(), subId)
          .run()
        return
      }
      if (!previous) {
        requireValue(
          !current || current.status === 'canceled',
          'billing_subscription_conflict',
          409,
        )
        const transaction = await this.paddle.data(
          `/transactions/${checkout.transaction_id}`,
        )
        requireValue(
          transaction.id === checkout.transaction_id &&
            transaction.subscription_id === subId &&
            transaction.customer_id === s.customer &&
            transaction.status === 'completed',
          'billing_binding_unverified',
          409,
        )
        const metadata = object(transaction.custom_data)
        requireValue(
          metadata.shadow_checkout === checkout.id &&
            metadata.shadow_environment === this.c.mode,
          'billing_binding_unverified',
          409,
        )
        const items = Array.isArray(transaction.items) ? transaction.items : []
        requireValue(
          items.length === 1 &&
            object(items[0]).quantity === 1 &&
            object(object(items[0]).price).id === checkout.price_id,
          'billing_binding_unverified',
          409,
        )
      }
      requireValue(
        !binding.customer_id || binding.customer_id === s.customer,
        'billing_customer_conflict',
        409,
      )
      requireValue(
        !previous ||
          (previous.account_id === checkout.account_id &&
            previous.customer_id === s.customer),
        'billing_subscription_conflict',
        409,
      )
      // An unsupported price is suspended; Cloud limits only satisfy the row checks.
      const limits = this.c.limits[s.tier === 'plus' ? 'plus' : 'cloud']
      const statements = []
      if (!previous)
        statements.push(
          this.env.DB.prepare(
            'UPDATE billing_accounts SET customer_id=?,current_subscription_id=? WHERE account_id=?',
          ).bind(s.customer, s.id, checkout.account_id),
        )
      statements.push(
        this.env.DB.prepare(
          `INSERT INTO billing_subscriptions(id,account_id,environment,customer_id,checkout_id,price_id,plan,status,period_start,period_end,cancel_at_end,provider_version,state_hash,last_event_id,last_event_at,updated_at,entitlement,quota_bytes,grace_days,tier,device_limit,history_days)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET price_id=excluded.price_id,plan=excluded.plan,status=excluded.status,period_start=excluded.period_start,period_end=excluded.period_end,cancel_at_end=excluded.cancel_at_end,provider_version=excluded.provider_version,state_hash=excluded.state_hash,last_event_id=excluded.last_event_id,last_event_at=excluded.last_event_at,updated_at=excluded.updated_at,entitlement=excluded.entitlement,quota_bytes=excluded.quota_bytes,grace_days=excluded.grace_days,tier=excluded.tier,device_limit=excluded.device_limit,history_days=excluded.history_days WHERE billing_subscriptions.provider_version<excluded.provider_version`,
        ).bind(
          s.id,
          checkout.account_id,
          this.c.mode,
          s.customer,
          checkout.id,
          s.price,
          s.plan,
          s.status,
          s.periodStart,
          s.periodEnd,
          Number(s.cancelAtEnd),
          s.version,
          s.digest,
          event,
          occurred,
          Date.now(),
          s.state,
          limits.quota,
          this.c.grace,
          s.tier,
          limits.devices,
          limits.historyDays,
        ),
      )
      statements.push(
        this.env.DB.prepare(
          "UPDATE billing_checkouts SET state='completed' WHERE id=?",
        ).bind(checkout.id),
      )
      await this.env.DB.batch(statements)
    })
  }
  async process(n: Notification): Promise<void> {
    let data = n.data
    if (n.type.startsWith('transaction.')) {
      const transaction = await this.paddle.data(
        `/transactions/${paddleId(data.id, 'txn')}`,
      )
      if (!transaction.subscription_id) return
      data = await this.paddle.data(
        `/subscriptions/${paddleId(transaction.subscription_id, 'sub')}`,
      )
    } else
      data = await this.paddle.data(
        `/subscriptions/${paddleId(data.id, 'sub')}`,
      )
    await this.resolveSubscription(data, n.id, n.occurred)
  }
  async drain(): Promise<void> {
    await this.init()
    const rows = (
      await this.env.DB.prepare(
        "SELECT * FROM billing_events WHERE outcome='pending' AND next_attempt<=? ORDER BY received_at,id LIMIT 10",
      )
        .bind(Date.now())
        .all<{
          id: string
          event_type: string
          provider_id: string
          occurred_at: number
          attempts: number
          error_code: string | null
        }>()
    ).results
    for (const row of rows) {
      try {
        await this.process({
          id: row.id,
          type: row.event_type,
          occurred: row.occurred_at,
          data: { id: row.provider_id },
        })
        await this.env.DB.prepare(
          "UPDATE billing_events SET outcome='applied',error_code=NULL WHERE id=?",
        )
          .bind(row.id)
          .run()
      } catch (error) {
        if (error instanceof ProviderFault && error.httpStatus === 404) {
          // Count consecutive 404s in the fixed error code; any other error resets it.
          const previous = /^billing_provider_not_found_([0-9])$/.exec(
            row.error_code ?? '',
          )
          const seen = previous ? Number(previous[1]) + 1 : 1
          const ignored = seen >= NOT_FOUND_LIMIT
          await this.env.DB.prepare(
            'UPDATE billing_events SET attempts=attempts+1,next_attempt=?,error_code=?,outcome=? WHERE id=?',
          )
            .bind(
              Date.now() + NOT_FOUND_SPACING_MS,
              ignored
                ? 'billing_provider_not_found'
                : `billing_provider_not_found_${seen}`,
              ignored ? 'ignored' : 'pending',
              row.id,
            )
            .run()
          continue
        }
        const code =
          error instanceof Fault ? error.code : 'billing_processing_failed'
        await this.env.DB.prepare(
          'UPDATE billing_events SET attempts=attempts+1,next_attempt=?,error_code=?,outcome=? WHERE id=?',
        )
          .bind(
            Date.now() +
              Math.min(3600000, 10000 * 2 ** Math.min(row.attempts, 8)),
            code,
            row.attempts >= 11 ? 'review' : 'pending',
            row.id,
          )
          .run()
      }
    }
  }
  async reconcile(account: string): Promise<void> {
    const binding = await this.binding(account)
    const permitted = await this.env.DB.prepare(
      'UPDATE billing_accounts SET reconcile_after=? WHERE account_id=? AND reconcile_after<=?',
    )
      .bind(Date.now() + 30000, account, Date.now())
      .run()
    requireValue(
      permitted.meta.changes === 1,
      'billing_reconcile_throttled',
      429,
    )
    if (binding.current_subscription_id) {
      const s = await this.paddle.data(
        `/subscriptions/${paddleId(binding.current_subscription_id, 'sub')}`,
      )
      await this.resolveSubscription(
        s,
        `reconcile:${crypto.randomUUID()}`,
        Date.now(),
      )
    }
    const pending = await this.pending(account)
    if (pending) {
      requireValue(pending.transaction_id, 'billing_checkout_uncertain', 409)
      const t = await this.paddle.data(
        `/transactions/${pending.transaction_id}`,
      )
      if (t.status === 'canceled')
        await this.env.DB.prepare(
          "UPDATE billing_checkouts SET state='canceled' WHERE id=?",
        )
          .bind(pending.id)
          .run()
      if (t.subscription_id)
        await this.resolveSubscription(
          await this.paddle.data(
            `/subscriptions/${paddleId(t.subscription_id, 'sub')}`,
          ),
          `reconcile:${crypto.randomUUID()}`,
          Date.now(),
        )
    }
  }
  async portal(account: string): Promise<Data> {
    const binding = await this.binding(account)
    requireValue(binding.customer_id, 'billing_no_subscription', 409)
    const result = await this.paddle.data(
      `/customers/${paddleId(binding.customer_id, 'ctm')}/portal-sessions`,
      'POST',
      {
        subscription_ids: binding.current_subscription_id
          ? [binding.current_subscription_id]
          : [],
      },
    )
    const url = String(object(object(result.urls).general).overview)
    const parsed = new URL(url)
    requireValue(
      parsed.protocol === 'https:' &&
        !parsed.username &&
        !parsed.password &&
        parsed.hostname ===
          (this.c.mode === 'sandbox'
            ? 'sandbox-customer-portal.paddle.com'
            : 'customer-portal.paddle.com'),
      'billing_invalid_portal_url',
      502,
    )
    return { url, environment: this.c.mode }
  }
  // Cloud to Plus is an upgrade, charged now and refused if that payment fails.
  // Every other change (downgrade or interval) is billed with the next period.
  // `nextPeriod` is the F33 fallback for an upgrade whose immediate charge
  // Paddle refuses as below its minimum (a credit balance covers it).
  switchTerms(live: Data, target: PlanKey, nextPeriod = false) {
    const items = Array.isArray(live.items) ? live.items : []
    const current =
      items.length === 1
        ? planOf(this.c, object(object(items[0]).price).id)
        : null
    requireValue(current, 'billing_switch_unavailable', 409)
    const upgrade = tierOf(current) === 'cloud' && tierOf(target) === 'plus'
    // D7: Paddle accepts only prorated_immediately, full_immediately or do_not_bill
    // when the billing interval changes, so an interval switch is charged (or
    // credited) now, like an upgrade. A same-interval downgrade stays next-period.
    const intervalChange = current.split('_')[1] !== target.split('_')[1]
    const now = (upgrade || intervalChange) && !(nextPeriod && upgrade)
    return {
      current,
      upgrade,
      now,
      body: {
        items: [{ price_id: this.c.prices[target], quantity: 1 }],
        proration_billing_mode: now
          ? 'prorated_immediately'
          : 'prorated_next_billing_period',
        ...(now ? { on_payment_failure: 'prevent_change' } : {}),
      },
    }
  }
  async preview(account: string, requested: unknown): Promise<Data> {
    return this.diagnose('preview', () => this.previewPlan(account, requested))
  }
  private async previewPlan(
    account: string,
    requested: unknown,
  ): Promise<Data> {
    const plan = planKey(requested)
    const s = await this.current(account)
    requireValue(s, 'billing_no_subscription', 409)
    this.stage = 'price'
    await this.paddle.price(plan)
    this.stage = 'read'
    const live = await this.paddle.data(`/subscriptions/${s.id}`)
    requireValue(
      live.customer_id === s.customer_id &&
        live.status === 'active' &&
        !live.scheduled_change,
      'billing_switch_unavailable',
      409,
    )
    let terms = this.switchTerms(live, plan)
    this.stage = 'preview'
    const result = await this.belowMinimum(
      terms.upgrade,
      () =>
        this.paddle.data(`/subscriptions/${s.id}/preview`, 'PATCH', terms.body),
      () => {
        terms = this.switchTerms(live, plan, true)
        return this.paddle.data(
          `/subscriptions/${s.id}/preview`,
          'PATCH',
          terms.body,
        )
      },
    )
    // A change billed now shows what is charged now; others show the next bill.
    const transaction = object(
        terms.now ? result.immediate_transaction : result.next_transaction,
      ),
      totals = object(object(transaction.details).totals)
    requireValue(
      typeof totals.grand_total === 'string' &&
        /^\d{1,12}$/.test(totals.grand_total) &&
        typeof totals.currency_code === 'string' &&
        /^[A-Z]{3}$/.test(totals.currency_code),
      'billing_invalid_preview',
      502,
    )
    return {
      plan,
      charge: terms.now ? 'now' : 'next_billing_period',
      // F33: the credit balance covers the upgrade; any difference is next bill.
      ...(this.fallback ? { creditCovers: true } : {}),
      // Unused time Paddle credits to the customer balance (for example yearly to
      // monthly), in minor units; '0' when none.
      credit:
        terms.now &&
        typeof totals.credit_to_balance === 'string' &&
        /^\d{1,12}$/.test(totals.credit_to_balance)
          ? totals.credit_to_balance
          : '0',
      version: live.updated_at,
      amount: totals.grand_total,
      currency: totals.currency_code,
      billingDate:
        !terms.now && transaction.billing_period
          ? object(transaction.billing_period).starts_at
          : null,
    }
  }
  // F33: an upgrade whose immediate charge Paddle refuses as below its minimum
  // charge (the customer's credit balance covers it) is asked again with
  // next-period billing. Only that exact code on an upgrade falls back; every
  // other answer is handled as before. The tier still follows the subscription
  // the backend reads back from Paddle afterwards, never this request.
  private async belowMinimum<T>(
    upgrade: boolean,
    first: () => Promise<T>,
    fallback: () => Promise<T>,
  ): Promise<T> {
    try {
      return await first()
    } catch (error) {
      if (
        !upgrade ||
        !(error instanceof ProviderFault) ||
        error.paddleCode !== BELOW_MINIMUM_CHARGE
      )
        throw error
      this.fallback = error.paddleCode
      return fallback()
    }
  }
  // One billing_change event per preview or plan change: operation, result, the
  // Paddle call it was on (step), and for a provider failure its class, HTTP
  // status and allowlisted Paddle code (F14 pattern). A definite rejection before
  // anything was changed returns billing_change_rejected; a failure after a
  // change was sent keeps its own code, since the change may have applied.
  private async diagnose<T>(
    operation: string,
    work: () => Promise<T>,
  ): Promise<T> {
    const entry: Record<string, string> = {
      event: 'billing_change',
      operation,
      result: 'failed',
    }
    const started = Date.now()
    this.stage = 'none'
    this.fallback = null
    try {
      const out = await work()
      entry.result = 'ok'
      return out
    } catch (error) {
      if (
        error instanceof ProviderFault ||
        error instanceof BillingConfigFault
      ) {
        Object.assign(entry, createOutcome(error, this.paddle.lastStatus))
        entry.reason =
          error instanceof BillingConfigFault ? error.reason : error.code
        if (
          error instanceof ProviderFault &&
          entry.class === 'rejected' &&
          this.stage !== 'reread'
        ) {
          entry.result = 'rejected'
          throw new Fault('billing_change_rejected', 502)
        }
      } else
        entry.reason =
          error instanceof Fault &&
          /^(billing|account)_[a-z_]{1,48}$/.test(error.code)
            ? error.code
            : 'other'
      throw error
    } finally {
      entry.step = this.stage
      entry.duration_ms = String(Date.now() - started)
      // F33: logged with the Paddle code that caused the fallback.
      if (this.fallback && entry.result === 'ok')
        Object.assign(entry, { class: 'fallback', paddle_code: this.fallback })
      this.log(entry)
    }
  }
  async change(
    account: string,
    action: string,
    plan?: unknown,
    version?: unknown,
  ): Promise<void> {
    return this.diagnose(
      ['cancel', 'resume', 'switch'].includes(action) ? action : 'other',
      () => this.changePlan(account, action, plan, version),
    )
  }
  private async changePlan(
    account: string,
    action: string,
    plan?: unknown,
    version?: unknown,
  ): Promise<void> {
    const s = await this.current(account)
    requireValue(s, 'billing_no_subscription', 409)
    // Mutations are serialized, never blindly retried. Re-fetch afterward for projection.
    await this.locked(account, async () => {
      this.stage = 'read'
      const live = await this.paddle.data(`/subscriptions/${s.id}`)
      requireValue(
        live.customer_id === s.customer_id,
        'billing_customer_conflict',
        409,
      )
      if (action === 'cancel') {
        requireValue(
          live.status === 'active' || live.status === 'past_due',
          'billing_cancel_requires_portal',
          409,
        )
        if (
          !live.scheduled_change ||
          object(live.scheduled_change).action !== 'cancel'
        ) {
          this.stage = 'cancel'
          await this.paddle.data(`/subscriptions/${s.id}/cancel`, 'POST', {
            effective_from: 'next_billing_period',
          })
        }
      } else if (action === 'resume') {
        requireValue(
          live.status === 'active' &&
            live.scheduled_change &&
            object(live.scheduled_change).action === 'cancel',
          'billing_resume_unavailable',
          409,
        )
        this.stage = 'resume'
        await this.paddle.data(`/subscriptions/${s.id}`, 'PATCH', {
          scheduled_change: null,
        })
      } else {
        requireValue(
          action === 'switch' &&
            PLAN_KEYS.includes(plan as PlanKey) &&
            live.status === 'active' &&
            !live.scheduled_change,
          'billing_switch_unavailable',
          409,
        )
        const target = planKey(plan),
          terms = this.switchTerms(live, target)
        if (terms.current === target) return
        requireValue(
          typeof version === 'string' && version === live.updated_at,
          'billing_preview_stale',
          409,
        )
        this.stage = 'price'
        await this.paddle.price(target)
        this.stage = 'switch'
        await this.belowMinimum(
          terms.upgrade,
          () => this.paddle.data(`/subscriptions/${s.id}`, 'PATCH', terms.body),
          () =>
            this.paddle.data(
              `/subscriptions/${s.id}`,
              'PATCH',
              this.switchTerms(live, target, true).body,
            ),
        )
      }
    })
    this.stage = 'reread'
    await this.resolveSubscription(
      await this.paddle.data(`/subscriptions/${s.id}`),
      `management:${crypto.randomUUID()}`,
      Date.now(),
    )
  }
}

// The checkout intent named in a notification's custom data, if any; null when
// the custom data or the intent ID is malformed.
function checkoutIntent(
  data: Data,
): { custom: Data; checkout: string | null } | null {
  try {
    const custom = data.custom_data ? object(data.custom_data) : {}
    return {
      custom,
      checkout:
        typeof custom.shadow_checkout === 'string'
          ? id(custom.shadow_checkout)
          : null,
    }
  } catch {
    return null
  }
}

// Paddle's answer when an immediate charge is below its minimum charge amount.
export const BELOW_MINIMUM_CHARGE =
  'subscription_update_transaction_balance_less_than_charge_limit'

// Fixed fields for a failed create call: class, HTTP status (0 when Paddle never
// answered) and the allowlisted Paddle error code.
function createOutcome(
  error: unknown,
  lastStatus: number | null,
): Record<string, string> {
  if (error instanceof ProviderFault || error instanceof BillingConfigFault) {
    const status = error.httpStatus ?? 0
    return {
      class:
        error instanceof ProviderFault
          ? error.providerClass
          : providerClass(status, error.paddleCode),
      status: String(status),
      paddle_code: error.paddleCode,
    }
  }
  // Paddle answered, but the answer could not be read as a transaction.
  return {
    class: 'invalid_response',
    status: String(lastStatus ?? 0),
    paddle_code: 'none',
  }
}

export async function billingRoute(
  request: Request,
  env: Env,
  fetcher?: Fetcher,
): Promise<Response> {
  const actor = await authenticate(request, env),
    path = new URL(request.url).pathname
  let service: BillingService
  try {
    service = new BillingService(env, fetcher)
  } catch (error) {
    if (path === '/v1/billing/status' && request.method === 'GET')
      return reply({
        configured: false,
        provider: 'paddle',
        environment: null,
        plan: 'free',
        status: 'unconfigured',
      })
    throw error
  }
  await service.binding(actor.account.id)
  if (request.method === 'GET' && path === '/v1/billing/status')
    return reply({
      ...(await service.status(actor.account.id)),
      access: access(actor.account),
      level: level(actor.account),
    })
  if (request.method === 'GET' && path === '/v1/billing/plans')
    return reply({ environment: service.c.mode, plans: await service.plans() })
  requireValue(request.method === 'POST', 'not_found', 404)
  const body = await json(request)
  requireValue(
    Object.keys(body).every((k) =>
      ['plan', 'confirmed', 'version'].includes(k),
    ),
    'billing_invalid_request',
  )
  if (path === '/v1/billing/reconcile') {
    await service.reconcile(actor.account.id)
    return reply({ accepted: true })
  }
  if (path === '/v1/billing/preview')
    return reply(await service.preview(actor.account.id, body.plan))
  requireValue(body.confirmed === true, 'billing_confirmation_required')
  if (path === '/v1/billing/checkout')
    return reply(await service.checkout(actor, body.plan))
  if (path === '/v1/billing/portal')
    return reply(await service.portal(actor.account.id))
  const action = path.split('/').at(-1)!
  requireValue(
    ['cancel', 'resume', 'switch'].includes(action),
    'not_found',
    404,
  )
  await service.change(actor.account.id, action, body.plan, body.version)
  return reply({ accepted: true })
}

export async function ensureBillingDeletionSafe(
  env: Env,
  account: string,
  fetcher?: Fetcher,
): Promise<void> {
  const binding = await env.DB.prepare(
    'SELECT account_id FROM billing_accounts WHERE account_id=?',
  )
    .bind(account)
    .first()
  if (!binding) return
  const service = new BillingService(env, fetcher)
  await service.reconcile(account)
  const pending = await service.pending(account),
    current = await service.current(account)
  requireValue(
    !pending && (!current || current.status === 'canceled'),
    'billing_cancel_before_deletion',
    409,
  )
}

export async function scheduledBilling(
  env: Env,
  fetcher?: Fetcher,
): Promise<void> {
  if (!env.PADDLE_ENVIRONMENT) return
  const service = new BillingService(env, fetcher)
  await service.drain()
  const due = (
    await env.DB.prepare(
      "SELECT b.account_id FROM billing_accounts b JOIN accounts a ON a.id=b.account_id WHERE a.status='active' AND b.current_subscription_id IS NOT NULL AND a.period_end+a.grace_days*86400000<? AND b.reconcile_after<=? ORDER BY b.reconcile_after,b.account_id LIMIT 10",
    )
      .bind(Date.now() + 86400000, Date.now())
      .all<{ account_id: string }>()
  ).results
  for (const row of due) {
    try {
      await service.reconcile(row.account_id)
    } catch {
      /* Failed reconciliation must not force deletion. */
    }
  }
  // Provider check: the key is accepted and all four prices still pass their rules.
  await service.plans()
}

// One fixed-field event per scheduled billing run: the result, plus a fixed sub-code
// (and price rule) on failure. Never a message, value or length.
export function billingScheduled(
  error: unknown,
  log: (entry: Record<string, string>) => void = console.warn,
): void {
  const entry: Record<string, string> = { event: 'billing_scheduled' }
  if (error === null) entry.result = 'ok'
  else {
    entry.result = 'failed'
    if (error instanceof BillingConfigFault) {
      entry.reason = error.reason
      if (error.rule) entry.rule = error.rule
    } else if (
      error instanceof Fault &&
      /^billing_[a-z_]{1,48}$/.test(error.code)
    )
      entry.reason = error.code
    else {
      entry.reason = 'other'
      const name = error instanceof Error ? error.name : ''
      entry.error = /^[A-Za-z]{1,40}$/.test(name) ? name : 'Error'
    }
  }
  log(entry)
}
