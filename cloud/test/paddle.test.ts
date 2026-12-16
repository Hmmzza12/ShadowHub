import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { after, before, test } from 'node:test'
import { getPlatformProxy } from 'wrangler'
import type { Actor, Env } from '../src/types.ts'
import {
  authenticate,
  access,
  level,
  login as identityLogin,
} from '../src/auth.ts'
import dev from '../src/dev-worker.ts'
import production from '../src/worker.ts'
import { Fault, safe, hash } from '../src/http.ts'
import { SupabaseIdentityProvider } from '../src/identity/supabase.ts'
import { generateKeyPair, exportJWK, SignJWT } from 'jose'
import { api } from '../src/api.ts'
import {
  BELOW_MINIMUM_CHARGE,
  BillingService,
  billingRoute,
  billingScheduled,
  CREATE_TIMEOUT_MS,
  NOT_FOUND_LIMIT,
  NOT_FOUND_SPACING_MS,
  ensureBillingDeletionSafe,
} from '../src/billing/service.ts'
import { scheduledJobs } from '../src/scheduled.ts'
import {
  BillingConfigFault,
  config,
  object,
  PaddleBillingProvider,
  subscription,
  type Data,
  type Fetcher,
} from '../src/billing/paddle.ts'
import { checkoutPage } from '../src/billing/checkout-page.ts'
import { maintain } from '../src/maintenance.ts'
import { grantSql } from '../scripts/grant-plan.ts'

let env: Env,
  dispose: () => Promise<void>,
  serial = 0
const pid = (prefix: string) =>
  `${prefix}_${String(++serial).padStart(26, '0')}`
const monthly = pid('pri'),
  yearly = pid('pri'),
  plusMonthly = pid('pri'),
  plusYearly = pid('pri')
const prices: Record<string, string> = {
  cloud_monthly: monthly,
  cloud_yearly: yearly,
  plus_monthly: plusMonthly,
  plus_yearly: plusYearly,
}
const amounts: Record<string, string> = {
  [monthly]: '299',
  [yearly]: '2940',
  [plusMonthly]: '499',
  [plusYearly]: '4788',
}
const transactions = new Map<string, Data>(),
  subscriptions = new Map<string, Data>()
const requests: { path: string; method: string; body: Data }[] = []
let failCreate = false,
  failUpgrade = false,
  // F33: Paddle refuses an immediate upgrade charge as below its minimum.
  belowMinimum = false,
  // Paddle accepts a change but its subscription does not show it yet.
  keepItems = false,
  authFail = false,
  priceOverride: Data | null = null,
  // Replaces Paddle's answer to POST /transactions (it may also throw).
  createOverride: (() => Response) | null = null,
  // Replaces Paddle's answer to PATCH /subscriptions/{id}/preview (it may also throw).
  previewOverride: (() => Response) | null = null
const fetcher: Fetcher = async (input, options) => {
  const url = new URL(String(input)),
    path = url.pathname,
    method = options?.method ?? 'GET'
  assert.equal(url.origin, 'https://sandbox-api.paddle.com')
  assert.equal(options?.redirect, 'manual')
  const body = options?.body ? (JSON.parse(String(options.body)) as Data) : {}
  requests.push({ path, method, body })
  if (authFail)
    return Response.json({ error: { code: 'forbidden' } }, { status: 403 })
  let data: unknown
  if (path.startsWith('/prices/')) {
    const price = path.split('/').at(-1)
    data = {
      id: price,
      status: 'active',
      trial_period: null,
      billing_cycle: {
        interval: price === monthly || price === plusMonthly ? 'month' : 'year',
        frequency: 1,
      },
      unit_price: {
        amount: amounts[price!] ?? '100',
        currency_code: 'EUR',
      },
      ...priceOverride,
    }
  } else if (path === '/transactions' && method === 'POST') {
    if (failCreate) throw Error('simulated uncertain network failure')
    if (createOverride) return createOverride()
    const id = pid('txn')
    data = {
      ...body,
      id,
      status: 'draft',
      subscription_id: null,
      customer_id: body.customer_id ?? pid('ctm'),
      items: (body.items as Data[]).map((item) => ({
        quantity: 1,
        price: { id: item.price_id },
      })),
    }
    transactions.set(id, data as Data)
  } else if (path.startsWith('/transactions/'))
    data = transactions.get(path.split('/')[2]!)
  else if (path.startsWith('/customers/'))
    data = {
      urls: {
        general: {
          overview:
            'https://sandbox-customer-portal.paddle.com/cpl_test?token=synthetic',
        },
      },
    }
  else if (path.startsWith('/subscriptions/')) {
    const s = subscriptions.get(path.split('/')[2]!)
    if (
      s &&
      belowMinimum &&
      method === 'PATCH' &&
      body.proration_billing_mode === 'prorated_immediately'
    )
      return Response.json(
        { error: { code: BELOW_MINIMUM_CHARGE } },
        { status: 400 },
      )
    if (s && path.endsWith('/preview') && previewOverride)
      return previewOverride()
    if (s && path.endsWith('/preview'))
      return Response.json({
        data: {
          immediate_transaction:
            body.proration_billing_mode === 'prorated_immediately'
              ? {
                  details: {
                    totals: { grand_total: '200', currency_code: 'EUR' },
                  },
                }
              : null,
          next_transaction: {
            billing_period: { starts_at: '2026-12-01T00:00:00Z' },
            details: { totals: { grand_total: '3200', currency_code: 'EUR' } },
          },
        },
      })
    if (
      s &&
      failUpgrade &&
      method === 'PATCH' &&
      body.proration_billing_mode === 'prorated_immediately'
    )
      return Response.json(
        { error: { code: 'subscription_payment_declined' } },
        { status: 400 },
      )
    if (s && method !== 'GET') {
      if (path.endsWith('/cancel'))
        s.scheduled_change = {
          action: 'cancel',
          effective_at: (s.current_billing_period as Data).ends_at,
        }
      else if ('scheduled_change' in body)
        s.scheduled_change = body.scheduled_change
      else if (body.items && !keepItems)
        s.items = (body.items as Data[]).map((i) => ({
          quantity: 1,
          price: { id: i.price_id },
        }))
      s.updated_at = new Date(
        Date.parse(String(s.updated_at)) + 1000,
      ).toISOString()
    }
    data = s
  }
  return Response.json(data ? { data } : { error: { code: 'not_found' } }, {
    status: data ? 200 : 404,
  })
}
before(async () => {
  const proxy = await getPlatformProxy<Env>({
    configPath: 'wrangler.dev.jsonc',
    persist: false,
    remoteBindings: false,
  })
  env = proxy.env
  dispose = proxy.dispose
  for (const filename of [
    '0001_cloud.sql',
    '0002_paddle.sql',
    '0003_auth.sql',
    '0004_cloud_tiers.sql',
    '0005_library_sync.sql',
    '0006_restore_points.sql',
    '0007_granted_plans.sql',
    '0008_achievement_lists.sql',
  ]) {
    const sql = await readFile(
      new URL(`../migrations/${filename}`, import.meta.url),
      'utf8',
    )
    await env.DB.exec(sql.replace(/^--.*$/gm, '').replace(/\r?\n/g, ' '))
    if (filename === '0001_cloud.sql') {
      await env.DB.prepare(
        "INSERT INTO accounts(id,subject,created_at,entitlement,quota_bytes,period_end) VALUES('preupgrade','existing-customer',1,'active',1000,123456)",
      ).run()
      await env.DB.prepare(
        "INSERT INTO devices(account_id,id,name,platform,created_at,last_seen) VALUES('preupgrade','existing-device','PC','windows',1,2)",
      ).run()
      await env.DB.prepare(
        "INSERT INTO profiles(account_id,id) VALUES('preupgrade','existing-profile')",
      ).run()
    }
  }
  Object.assign(env, {
    CLOUD_ENVIRONMENT: 'sandbox',
    PADDLE_ENVIRONMENT: 'sandbox',
    PADDLE_API_KEY: 'pdl_sdbx_apikey_fixture_only',
    PADDLE_CLIENT_TOKEN: 'test_fixture',
    PADDLE_WEBHOOK_SECRET: 'fixture-only-signing-secret-no-real-credential',
    PADDLE_CLOUD_MONTHLY_PRICE_ID: monthly,
    PADDLE_CLOUD_YEARLY_PRICE_ID: yearly,
    PADDLE_PLUS_MONTHLY_PRICE_ID: plusMonthly,
    PADDLE_PLUS_YEARLY_PRICE_ID: plusYearly,
    PADDLE_CHECKOUT_URL: 'https://checkout.example/checkout',
    PADDLE_CLOUD_QUOTA_BYTES: '104857600',
    PADDLE_PLUS_QUOTA_BYTES: '1048576000',
    PADDLE_CLOUD_DEVICE_LIMIT: '2',
    PADDLE_PLUS_DEVICE_LIMIT: '5',
    PADDLE_CLOUD_HISTORY_DAYS: '30',
    PADDLE_PLUS_HISTORY_DAYS: '365',
  })
})
after(async () => {
  await dispose?.()
})

test('cryptographic identity exchange keeps Paddle entitlement and encrypted object access on the same account across PCs and linking', async () => {
  const issuer = 'https://abcdefghijklmnopqrst.supabase.co/auth/v1',
    subject = crypto.randomUUID()
  const key = await generateKeyPair('ES256')
  const jwk = {
    ...(await exportJWK(key.publicKey)),
    alg: 'ES256',
    kid: 'fixture',
  }
  let methods = ['email']
  const identity = new SupabaseIdentityProvider(
    {
      provider: 'supabase',
      url: issuer.replace('/auth/v1', ''),
      issuer,
      audience: 'authenticated',
      publishableKey: 'sb_publishable_synthetic_only',
      environment: 'sandbox',
      manualLinking: false,
    },
    async (url) =>
      url.endsWith('jwks.json')
        ? Response.json({ keys: [jwk] })
        : Response.json({
            id: subject,
            email: 'same@example.invalid',
            email_confirmed_at: '2026-01-01T00:00:00Z',
            identities: methods.map((provider) => ({ provider })),
            factors: [],
          }),
  )
  const sign = async () => {
    const now = Math.floor(Date.now() / 1000)
    const proof = await new SignJWT({
      sub: subject,
      iss: issuer,
      aud: 'authenticated',
      iat: now,
      exp: now + 3600,
      session_id: crypto.randomUUID(),
      aal: 'aal1',
      role: 'authenticated',
      amr: [{ method: 'password', timestamp: now }],
    })
      .setProtectedHeader({ alg: 'ES256', kid: 'fixture' })
      .sign(key.privateKey)
    const response = await identityLogin(
      new Request('https://cloud.example/v1/login', {
        method: 'POST',
        body: JSON.stringify({
          proof,
          deviceId: crypto.randomUUID(),
          deviceName: 'Synthetic identity PC',
          platform: 'windows',
        }),
      }),
      env,
      identity,
    )
    return (await response.json()) as {
      token: string
      accountId: string
      deviceId: string
    }
  }
  const call = async (
    session: { token: string },
    path: string,
    method = 'GET',
    body?: unknown,
    headers?: Record<string, string>,
  ) =>
    safe(() =>
      api(
        new Request(`https://cloud.example${path}`, {
          method,
          headers: { authorization: `Bearer ${session.token}`, ...headers },
          ...(body === undefined
            ? {}
            : {
                body:
                  body instanceof Uint8Array
                    ? (body as Uint8Array<ArrayBuffer>)
                    : JSON.stringify(body),
              }),
        }),
        env,
        identity,
      ),
    )
  const a = await sign(),
    objectId = crypto.randomUUID(),
    payload = new Uint8Array(100)
  payload.set([83, 72, 67, 49])
  const reservation = {
    id: objectId,
    size: payload.length,
    digest: await hash(payload),
  }
  assert.equal(
    (await call(a, '/v1/objects/reserve', 'POST', reservation)).status,
    403,
  )
  const actor = await authenticate(
    new Request('https://cloud.example', {
      headers: { authorization: `Bearer ${a.token}` },
    }),
    env,
  )
  const owner = {
    actor,
    token: a.token,
    service: new BillingService(env, fetcher),
  }
  const paid = await purchased(owner)
  await receive(owner, paid)
  assert.equal(
    (await call(a, '/v1/objects/reserve', 'POST', reservation)).status,
    200,
  )
  const put = (await (
    await call(a, '/v1/grants', 'POST', { objectId, operation: 'put' })
  ).json()) as { grant: string }
  assert.equal(
    (
      await call(a, `/v1/objects/${objectId}`, 'PUT', payload, {
        'x-transfer-grant': put.grant,
      })
    ).status,
    200,
  )
  methods = ['email', 'google']
  const b = await sign()
  assert.equal(a.accountId, b.accountId)
  assert.notEqual(a.deviceId, b.deviceId)
  const status = (await (await call(b, '/v1/account')).json()) as {
    entitlement: string
  }
  assert.equal(status.entitlement, 'active')
  const get = (await (
    await call(b, '/v1/grants', 'POST', { objectId, operation: 'get' })
  ).json()) as { grant: string }
  const downloaded = await call(
    b,
    `/v1/objects/${objectId}`,
    'GET',
    undefined,
    { 'x-transfer-grant': get.grant },
  )
  assert.equal(downloaded.status, 200)
  assert.deepEqual(new Uint8Array(await downloaded.arrayBuffer()), payload)
  await call(b, '/v1/session/revoke', 'POST', {})
  assert.equal((await call(b, '/v1/account')).status, 401)
  const again = await sign()
  assert.equal(again.accountId, a.accountId)
  assert.equal(
    (
      (await (await call(again, '/v1/account')).json()) as {
        entitlement: string
      }
    ).entitlement,
    'active',
  )
})
async function account(): Promise<{
  actor: Actor
  token: string
  service: BillingService
}> {
  const response = await dev.fetch(
    new Request('http://127.0.0.1/dev/login', {
      method: 'POST',
      body: JSON.stringify({
        proof: `fixture-${crypto.randomUUID()}`,
        deviceId: crypto.randomUUID(),
        deviceName: 'Synthetic PC',
        platform: 'test',
      }),
    }),
    env,
  )
  assert.equal(response.status, 200)
  const login = (await response.json()) as { token: string }
  const actor = await authenticate(
    new Request('https://test.invalid', {
      headers: { authorization: `Bearer ${login.token}` },
    }),
    env,
  )
  return {
    actor,
    token: login.token,
    service: new BillingService(env, fetcher),
  }
}
async function purchased(
  a: Awaited<ReturnType<typeof account>>,
  plan = 'cloud_monthly',
) {
  const checkout = await a.service.checkout(a.actor, plan),
    transaction = transactions.get(String(checkout.transactionReference))!
  const id = pid('sub'),
    now = Date.now()
  const s: Data = {
    id,
    customer_id: transaction.customer_id,
    custom_data: transaction.custom_data,
    collection_mode: 'automatic',
    status: 'active',
    updated_at: new Date(now).toISOString(),
    items: [{ quantity: 1, price: { id: prices[plan] } }],
    current_billing_period: {
      starts_at: new Date(now - 1000).toISOString(),
      ends_at: new Date(now + 86400000).toISOString(),
    },
    scheduled_change: null,
    canceled_at: null,
    paused_at: null,
  }
  Object.assign(transaction, { status: 'completed', subscription_id: id })
  subscriptions.set(id, s)
  return s
}
async function signed(
  s: Data,
  type = 'subscription.updated',
  event = pid('evt'),
  seconds = Math.floor(Date.now() / 1000),
  secret = env.PADDLE_WEBHOOK_SECRET!,
  rawOverride?: string,
): Promise<Request> {
  const raw =
    rawOverride ??
    JSON.stringify({
      event_id: event,
      event_type: type,
      occurred_at: new Date().toISOString(),
      notification_id: pid('ntf'),
      data: s,
    })
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const digest = await crypto.subtle.sign(
    'HMAC',
    key,
    new TextEncoder().encode(`${seconds}:${raw}`),
  )
  const signature = [...new Uint8Array(digest)]
    .map((x) => x.toString(16).padStart(2, '0'))
    .join('')
  return new Request('https://cloud.invalid/v1/billing/paddle/webhook', {
    method: 'POST',
    headers: { 'Paddle-Signature': `ts=${seconds};h1=${signature}` },
    body: raw,
  })
}
async function receive(
  a: Awaited<ReturnType<typeof account>>,
  s: Data,
  type = 'subscription.updated',
  event = pid('evt'),
) {
  const response = await a.service.receive(await signed(s, type, event))
  assert.equal(response.status, 202)
  await a.service.drain()
}
async function state(account: string) {
  return (await env.DB.prepare('SELECT * FROM accounts WHERE id=?')
    .bind(account)
    .first())! as unknown as Actor['account']
}

test('Paddle config fails closed and rejects API/token/Cloud environment mismatch', async () => {
  assert.throws(() => config({ ...env, PADDLE_API_KEY: undefined }))
  assert.throws(() => config({ ...env, CLOUD_ENVIRONMENT: 'live' }))
  assert.throws(() =>
    config({ ...env, PADDLE_API_BASE: 'https://evil.invalid' }),
  )
  assert.throws(() => config({ ...env, PADDLE_CLIENT_TOKEN: 'live_fixture' }))
  const a = await account()
  await a.service.init()
  const live = new BillingService(
    {
      ...env,
      CLOUD_ENVIRONMENT: 'live',
      PADDLE_ENVIRONMENT: 'live',
      PADDLE_API_KEY: 'pdl_live_apikey_fixture',
      PADDLE_CLIENT_TOKEN: 'live_fixture',
    },
    fetcher,
  )
  // The D1 environment was pinned to sandbox first; clients still see only
  // billing_not_configured, operators the sub-code.
  await assert.rejects(
    () => live.init(),
    (error: unknown) =>
      error instanceof BillingConfigFault &&
      error.code === 'billing_not_configured' &&
      error.reason === 'environment_pin_failed',
  )
})
test('forward migration preserves existing account/device/profile rows and billing constraints', async () => {
  const old = await state('preupgrade')
  assert.equal(old.entitlement, 'active')
  assert.equal(old.quota_bytes, 1000)
  // Paid access from before tiers maps to the Cloud tier.
  assert.deepEqual(
    [old.tier, old.device_limit, old.history_days, old.history_protect_before],
    ['cloud', 2, 30, 0],
  )
  assert.equal(old.period_end, 123456)
  assert.ok(
    await env.DB.prepare(
      "SELECT * FROM profiles WHERE account_id='preupgrade' AND id='existing-profile'",
    ).first(),
  )
  assert.ok(
    await env.DB.prepare(
      "SELECT * FROM devices WHERE account_id='preupgrade' AND id='existing-device'",
    ).first(),
  )
  const a = await account()
  await a.service.checkout(a.actor, 'cloud_monthly')
  await assert.rejects(
    () =>
      env.DB.prepare(
        "INSERT INTO billing_checkouts(id,account_id,environment,price_id,state,created_at) VALUES(?,?,? ,?,'creating',1)",
      )
        .bind(crypto.randomUUID(), a.actor.account.id, 'sandbox', monthly)
        .run(),
    /UNIQUE/,
  )
  await assert.rejects(
    () =>
      env.DB.prepare("UPDATE accounts SET status='deleting' WHERE id=?")
        .bind(a.actor.account.id)
        .run(),
    /billing_checkout_pending/,
  )
  const indexes = (
    await env.DB.prepare(
      "SELECT name FROM sqlite_master WHERE type='index' AND name LIKE 'billing_%'",
    ).all<{ name: string }>()
  ).results.map((r) => r.name)
  assert.ok(indexes.includes('billing_checkout_pending'))
  assert.ok(indexes.includes('billing_subscription_account'))
  assert.ok(indexes.includes('billing_events_pending'))
})
test('raw-body HMAC accepts realistic payloads; wrong secret, expiry, missing signature, mutation and oversize fail', async () => {
  const verifier = new PaddleBillingProvider(config(env)),
    event = pid('evt')
  assert.equal(
    (
      await verifier.verify(
        await signed({ id: pid('sub') }, 'subscription.created', event),
      )
    ).id,
    event,
  )
  await assert.rejects(
    () =>
      verifier.verify(
        new Request('https://test.invalid', { method: 'POST', body: '{}' }),
      ),
    /signature/,
  )
  await assert.rejects(
    async () =>
      verifier.verify(
        await signed(
          {},
          'subscription.created',
          pid('evt'),
          Math.floor(Date.now() / 1000),
          'wrong-secret',
        ),
      ),
    /signature/,
  )
  await assert.rejects(
    async () =>
      verifier.verify(
        await signed(
          {},
          'subscription.created',
          pid('evt'),
          Math.floor(Date.now() / 1000) - 30,
        ),
      ),
    /expired/,
  )
  const original = await signed({})
  const mutated = new Request(original.url, {
    method: 'POST',
    headers: original.headers,
    body: (await original.text()) + ' ',
  })
  await assert.rejects(() => verifier.verify(mutated), /signature/)
  await assert.rejects(
    async () =>
      verifier.verify(
        await signed(
          {},
          'subscription.updated',
          pid('evt'),
          Math.floor(Date.now() / 1000),
          env.PADDLE_WEBHOOK_SECRET,
          '{',
        ),
      ),
    /payload/,
  )
  await assert.rejects(
    async () =>
      verifier.verify(
        await signed(
          {},
          'subscription.updated',
          pid('evt'),
          Math.floor(Date.now() / 1000),
          env.PADDLE_WEBHOOK_SECRET,
          'x'.repeat(262145),
        ),
      ),
    /too_large/,
  )
})
test('checkout uses server identity/allowlisted price, suppresses duplicate creation and never grants access', async () => {
  const a = await account(),
    before = requests.filter((r) => r.path === '/transactions').length
  const first = await a.service.checkout(a.actor, 'cloud_monthly'),
    second = await a.service.checkout(a.actor, 'cloud_monthly')
  assert.deepEqual(first, second)
  assert.equal(
    requests.filter((r) => r.path === '/transactions').length,
    before + 1,
  )
  assert.equal((await state(a.actor.account.id)).entitlement, 'free')
  const req = new Request('https://cloud.invalid/v1/billing/checkout', {
    method: 'POST',
    headers: { authorization: `Bearer ${a.token}` },
    body: JSON.stringify({
      confirmed: true,
      plan: 'cloud_monthly',
      accountId: crypto.randomUUID(),
    }),
  })
  assert.equal((await safe(() => billingRoute(req, env, fetcher))).status, 400)
  await assert.rejects(
    () => a.service.checkout(a.actor, 'arbitrary-price'),
    /invalid_plan/,
  )
})
test('uncertain checkout creation blocks automatic second transaction and account deletion', async () => {
  const a = await account()
  failCreate = true
  try {
    await assert.rejects(
      () => a.service.checkout(a.actor, 'cloud_monthly'),
      /uncertain/,
    )
  } finally {
    failCreate = false
  }
  await assert.rejects(
    () => a.service.checkout(a.actor, 'cloud_monthly'),
    /uncertain/,
  )
  await assert.rejects(
    () => ensureBillingDeletionSafe(env, a.actor.account.id, fetcher),
    /uncertain/,
  )
})
test('verified inbox activates mapped purchase; duplicate and out-of-order events cannot roll back state', async () => {
  const a = await account(),
    s = await purchased(a),
    event = pid('evt')
  await receive(a, s, 'subscription.created', event)
  assert.equal((await state(a.actor.account.id)).entitlement, 'active')
  const old = structuredClone(s)
  s.scheduled_change = {
    action: 'cancel',
    effective_at: object(s.current_billing_period).ends_at,
  }
  s.updated_at = new Date(Date.parse(String(s.updated_at)) + 1000).toISOString()
  await receive(a, s)
  assert.equal((await state(a.actor.account.id)).entitlement, 'cancelled')
  subscriptions.set(String(s.id), old)
  await receive(a, old)
  assert.equal((await state(a.actor.account.id)).entitlement, 'cancelled')
  await receive(a, old, 'subscription.created', event)
  assert.equal(
    (
      await env.DB.prepare(
        'SELECT COUNT(*) AS n FROM billing_events WHERE id=?',
      )
        .bind(event)
        .first<{ n: number }>()
    )?.n,
    1,
  )
  subscriptions.set(String(s.id), s)
})
test('copied custom data or cross-account subscription cannot bind without recorded paid transaction', async () => {
  const a = await account(),
    s = await purchased(a),
    forged = { ...s, id: pid('sub') }
  subscriptions.set(String(forged.id), forged)
  await assert.rejects(
    () => a.service.resolveSubscription(forged, pid('evt'), Date.now()),
    /binding_unverified/,
  )
  assert.equal((await state(a.actor.account.id)).entitlement, 'free')
  const b = await account(),
    other = await purchased(b)
  const bad = { ...other, custom_data: s.custom_data }
  await assert.rejects(
    () => a.service.resolveSubscription(bad, pid('evt'), Date.now()),
    /binding_unverified/,
  )
  const unknown = {
    ...s,
    custom_data: { shadow_checkout: crypto.randomUUID() },
  }
  await assert.rejects(
    () => a.service.resolveSubscription(unknown, pid('evt'), Date.now()),
    /unknown_binding/,
  )
})
test('unsupported price and multi-item quantities fail closed, including changed subscription price', async () => {
  const a = await account(),
    s = await purchased(a)
  await receive(a, s)
  s.items = [{ quantity: 1, price: { id: pid('pri') } }]
  s.updated_at = new Date(Date.parse(String(s.updated_at)) + 1000).toISOString()
  await receive(a, s)
  assert.equal((await state(a.actor.account.id)).entitlement, 'suspended')
  const normalized = await subscription(
    { ...s, items: [{ quantity: 2, price: { id: monthly } }] },
    config(env),
  )
  assert.equal(normalized.plan, 'unsupported')
  assert.equal(normalized.tier, 'unsupported')
  const plus = await subscription(
    { ...s, items: [{ quantity: 1, price: { id: plusYearly } }] },
    config(env),
  )
  assert.deepEqual(
    [plus.plan, plus.tier, plus.state],
    ['yearly', 'plus', 'active'],
  )
})
test('cancel at period end, resume, monthly/yearly switch use provider-supported requests', async () => {
  const a = await account(),
    s = await purchased(a)
  await receive(a, s)
  await a.service.change(a.actor.account.id, 'cancel')
  assert.equal((await state(a.actor.account.id)).entitlement, 'cancelled')
  assert.equal(access(await state(a.actor.account.id)), 'active')
  await a.service.change(a.actor.account.id, 'resume')
  assert.equal((await state(a.actor.account.id)).entitlement, 'active')
  const preview = await a.service.preview(a.actor.account.id, 'cloud_yearly')
  // D7: an interval change is charged now (Paddle allows no next-period mode).
  assert.deepEqual([preview.charge, preview.amount], ['now', '200'])
  await assert.rejects(
    () =>
      a.service.change(a.actor.account.id, 'switch', 'cloud_yearly', 'stale'),
    /preview_stale/,
  )
  await a.service.change(
    a.actor.account.id,
    'switch',
    'cloud_yearly',
    preview.version,
  )
  assert.equal((await a.service.current(a.actor.account.id))?.plan, 'yearly')
  assert.deepEqual(
    [
      requests.at(-2)?.body.proration_billing_mode,
      requests.at(-2)?.body.on_payment_failure,
    ],
    ['prorated_immediately', 'prevent_change'],
  )
  const patches = requests.filter(
    (r) => r.method === 'PATCH' && !r.path.endsWith('/preview'),
  ).length
  await a.service.change(
    a.actor.account.id,
    'switch',
    'cloud_yearly',
    preview.version,
  )
  assert.equal(
    requests.filter((r) => r.method === 'PATCH' && !r.path.endsWith('/preview'))
      .length,
    patches,
  )
  assert.match(
    String((await a.service.portal(a.actor.account.id)).url),
    /^https:\/\/sandbox-customer-portal\.paddle\.com\//,
  )
})
test('missed webhook is recovered on demand; polling is bounded and no checkout result grants entitlement', async () => {
  const a = await account()
  await purchased(a)
  assert.equal((await state(a.actor.account.id)).entitlement, 'free')
  await a.service.reconcile(a.actor.account.id)
  assert.equal((await state(a.actor.account.id)).entitlement, 'active')
  await assert.rejects(
    () => a.service.reconcile(a.actor.account.id),
    /throttled/,
  )
})
test('past-due preserves paid boundary then grace; expired verified subscription enters existing deletion', async () => {
  const a = await account(),
    s = await purchased(a)
  await receive(a, s)
  const previous = await state(a.actor.account.id)
  s.status = 'past_due'
  s.updated_at = new Date(Date.parse(String(s.updated_at)) + 1000).toISOString()
  s.current_billing_period = {
    starts_at: new Date(previous.period_end).toISOString(),
    ends_at: new Date(previous.period_end + 86400000).toISOString(),
  }
  await receive(a, s)
  const due = await state(a.actor.account.id)
  assert.equal(due.period_end, previous.period_end)
  assert.equal(access(due), 'grace')
  assert.equal(access(due, previous.period_end + 31 * 86400000), 'inactive')
  await maintain(env)
  assert.equal((await state(a.actor.account.id)).status, 'active')
  // Deterministic expired provider period, no wall-clock sleeping or real account.
  const b = await account(),
    old = await purchased(b)
  old.status = 'canceled'
  old.current_billing_period = null
  old.canceled_at = new Date(Date.now() - 31 * 86400000).toISOString()
  await receive(b, old)
  await maintain(env)
  assert.equal((await state(b.actor.account.id)).status, 'deleted')
})
test('data deletion requires confirmed provider cancellation, not merely scheduled cancellation', async () => {
  const a = await account(),
    s = await purchased(a)
  await receive(a, s)
  await a.service.change(a.actor.account.id, 'cancel')
  await assert.rejects(
    () => ensureBillingDeletionSafe(env, a.actor.account.id, fetcher),
    /cancel_before_deletion/,
  )
  await env.DB.prepare(
    'UPDATE billing_accounts SET reconcile_after=0 WHERE account_id=?',
  )
    .bind(a.actor.account.id)
    .run()
  s.status = 'canceled'
  s.canceled_at = new Date().toISOString()
  s.updated_at = new Date(Date.parse(String(s.updated_at)) + 1000).toISOString()
  s.current_billing_period = null
  await ensureBillingDeletionSafe(env, a.actor.account.id, fetcher)
})
test('checkout page has only public token; no API secrets, account token or desktop privilege', async () => {
  const page = checkoutPage(env),
    html = await page.text()
  assert.match(html, /SANDBOX \/ TEST/)
  assert.match(html, /Paddle.Initialize/)
  assert.ok(!html.includes(env.PADDLE_API_KEY!))
  assert.ok(!html.includes(env.PADDLE_WEBHOOK_SECRET!))
  assert.match(
    page.headers.get('content-security-policy')!,
    /frame-ancestors 'none'/,
  )
  const response = await production.fetch(
    new Request('https://cloud.invalid/v1/billing/status'),
    env,
  )
  assert.equal(response.status, 503)
  assert.deepEqual(await response.json(), { error: 'identity_not_configured' })
})
test('concurrent checkouts serialize, same-version conflicts fail closed, active billing fences deletion', async () => {
  const a = await account()
  const results = await Promise.allSettled([
    a.service.checkout(a.actor, 'cloud_monthly'),
    a.service.checkout(a.actor, 'cloud_monthly'),
  ])
  assert.ok(results.some((r) => r.status === 'fulfilled'))
  const count = await env.DB.prepare(
    'SELECT COUNT(*) AS n FROM billing_checkouts WHERE account_id=?',
  )
    .bind(a.actor.account.id)
    .first<{ n: number }>()
  assert.equal(count?.n, 1)
  const s = await purchased(a)
  await receive(a, s)
  await assert.rejects(
    () =>
      a.service.resolveSubscription(
        { ...s, status: 'paused', paused_at: new Date().toISOString() },
        pid('evt'),
        Date.now(),
      ),
    /version_conflict/,
  )
  assert.equal((await state(a.actor.account.id)).entitlement, 'active')
  await assert.rejects(
    () =>
      env.DB.prepare("UPDATE accounts SET status='deleting' WHERE id=?")
        .bind(a.actor.account.id)
        .run(),
    /cancellation_unverified/,
  )
  const req = new Request('http://127.0.0.1/dev/entitlement', {
    method: 'POST',
    headers: { authorization: `Bearer ${a.token}` },
    body: '{}',
  })
  assert.equal((await dev.fetch(req, env)).status, 403)
})

test('two-tier config requires four distinct prices and Plus limits at least the Cloud limits', () => {
  const c = config(env)
  assert.deepEqual(c.prices, {
    cloud_monthly: monthly,
    cloud_yearly: yearly,
    plus_monthly: plusMonthly,
    plus_yearly: plusYearly,
  })
  assert.deepEqual(c.limits, {
    cloud: { quota: 104857600, devices: 2, historyDays: 30 },
    plus: { quota: 1048576000, devices: 5, historyDays: 365 },
  })
  assert.throws(
    () => config({ ...env, PADDLE_PLUS_YEARLY_PRICE_ID: monthly }),
    /not_configured/,
  )
  assert.throws(() =>
    config({ ...env, PADDLE_PLUS_MONTHLY_PRICE_ID: undefined }),
  )
  assert.throws(
    () => config({ ...env, PADDLE_PLUS_QUOTA_BYTES: '1' }),
    /not_configured/,
  )
  assert.throws(
    () => config({ ...env, PADDLE_PLUS_DEVICE_LIMIT: '1' }),
    /not_configured/,
  )
  assert.throws(
    () => config({ ...env, PADDLE_CLOUD_DEVICE_LIMIT: '0' }),
    /not_configured/,
  )
  assert.throws(
    () => config({ ...env, PADDLE_PLUS_HISTORY_DAYS: '3661' }),
    /not_configured/,
  )
  // The retired single-plan names cannot configure billing on their own.
  assert.throws(() =>
    config({
      ...env,
      PADDLE_CLOUD_MONTHLY_PRICE_ID: undefined,
      PADDLE_MONTHLY_PRICE_ID: monthly,
    } as Env),
  )
})
test('plans list all four prices with their tier and limits; old plan names are rejected', async () => {
  const a = await account()
  const plans = await a.service.plans()
  assert.deepEqual(
    plans.map((p) => [p.plan, p.tier, p.interval, p.amount, p.currency]),
    [
      ['cloud_monthly', 'cloud', 'month', '299', 'EUR'],
      ['cloud_yearly', 'cloud', 'year', '2940', 'EUR'],
      ['plus_monthly', 'plus', 'month', '499', 'EUR'],
      ['plus_yearly', 'plus', 'year', '4788', 'EUR'],
    ],
  )
  assert.deepEqual(
    [plans[0]!.quotaBytes, plans[0]!.deviceLimit, plans[0]!.historyDays],
    [104857600, 2, 30],
  )
  assert.deepEqual(
    [plans[3]!.quotaBytes, plans[3]!.deviceLimit, plans[3]!.historyDays],
    [1048576000, 5, 365],
  )
  for (const old of ['monthly', 'yearly', 'plus'])
    await assert.rejects(() => a.service.checkout(a.actor, old), /invalid_plan/)
})
test('a verified purchase projects its own tier limits and level; a free account stays free_account', async () => {
  const p = await account()
  assert.equal(level(await state(p.actor.account.id)), 'free_account')
  const plus = await purchased(p, 'plus_yearly')
  assert.equal((await state(p.actor.account.id)).tier, 'free_account')
  await receive(p, plus)
  let row = await state(p.actor.account.id)
  assert.deepEqual(
    [row.tier, row.quota_bytes, row.device_limit, row.history_days],
    ['plus', 1048576000, 5, 365],
  )
  assert.equal(row.history_protect_before, 0)
  assert.equal(level(row), 'plus')
  const status = await p.service.status(p.actor.account.id)
  assert.deepEqual([status.plan, status.tier], ['plus_yearly', 'plus'])
  const c = await account(),
    cloud = await purchased(c, 'cloud_monthly')
  await receive(c, cloud)
  row = await state(c.actor.account.id)
  assert.deepEqual(
    [row.tier, row.quota_bytes, row.device_limit, row.history_days],
    ['cloud', 104857600, 2, 30],
  )
  assert.equal(level(row), 'cloud')
})
test('a granted plan: Paddle events and the reconcile never write to or remove the grant, and when it ends the paid plan applies', async () => {
  const day = 86_400_000
  const p = await account()
  const id = p.actor.account.id
  const asActor = () =>
    authenticate(
      new Request('https://test.invalid', {
        headers: { authorization: `Bearer ${p.token}` },
      }),
      env,
    )
  const grants = async () =>
    (
      await env.DB.prepare(
        'SELECT plan,reason,starts_at,ends_at,created_at FROM account_grants WHERE account_id=?',
      )
        .bind(id)
        .all()
    ).results
  const now = Date.now()
  await env.DB.exec(
    grantSql(
      {
        account: id,
        plan: 'plus',
        startsAt: now - 1000,
        endsAt: now + 10 * day,
        reason: 'test grant',
      },
      now - 1000,
    ),
  )
  const before = await grants()
  assert.equal(before.length, 1)
  assert.equal(level((await asActor()).account), 'plus')

  // A verified Cloud purchase arrives, is updated, reconciled, and maintenance runs.
  const s = await purchased(p, 'cloud_monthly')
  await receive(p, s)
  const row = await state(id)
  assert.deepEqual(
    [row.tier, row.device_limit, row.history_days],
    ['cloud', 2, 30],
  )
  await receive(p, {
    ...s,
    updated_at: new Date(Date.now() + 1000).toISOString(),
  })
  await p.service.reconcile(id)
  await maintain(env)
  assert.deepEqual(await grants(), before)
  const during = (await asActor()).account
  assert.deepEqual(
    [level(during), during.granted, during.device_limit, during.history_days],
    ['plus', true, 5, 365],
  )
  assert.equal(
    (await state(id)).tier,
    'cloud',
    "Paddle's own state is untouched by the grant",
  )

  // The grant ends (grace too): the paid Cloud plan applies, and the grant row stays as the record.
  await env.DB.prepare(
    'UPDATE account_grants SET starts_at=?,ends_at=? WHERE account_id=?',
  )
    .bind(now - 50 * day, now - 40 * day, id)
    .run()
  const after = (await asActor()).account
  assert.deepEqual(
    [level(after), after.granted, after.device_limit, after.history_days],
    ['cloud', false, 2, 30],
  )
  assert.equal((await grants()).length, 1)
})
test('upgrade to Plus is charged now and refused if payment fails; downgrade is billed next period and protects history', async () => {
  const a = await account(),
    s = await purchased(a, 'cloud_monthly')
  await receive(a, s)
  const up = await a.service.preview(a.actor.account.id, 'plus_monthly')
  assert.deepEqual(
    [up.charge, up.amount, up.currency, up.billingDate],
    ['now', '200', 'EUR', null],
  )
  assert.equal(
    requests.at(-1)?.body.proration_billing_mode,
    'prorated_immediately',
  )
  assert.equal(requests.at(-1)?.body.on_payment_failure, 'prevent_change')
  assert.equal((await state(a.actor.account.id)).tier, 'cloud')
  failUpgrade = true
  try {
    await assert.rejects(
      () =>
        a.service.change(
          a.actor.account.id,
          'switch',
          'plus_monthly',
          up.version,
        ),
      /billing_change_rejected/,
    )
  } finally {
    failUpgrade = false
  }
  assert.equal((await state(a.actor.account.id)).tier, 'cloud')
  await a.service.change(
    a.actor.account.id,
    'switch',
    'plus_monthly',
    up.version,
  )
  const patch = requests
    .filter((r) => r.method === 'PATCH' && !r.path.endsWith('/preview'))
    .at(-1)!
  assert.deepEqual(
    [patch.body.proration_billing_mode, patch.body.on_payment_failure],
    ['prorated_immediately', 'prevent_change'],
  )
  let row = await state(a.actor.account.id)
  assert.deepEqual(
    [row.tier, row.device_limit, row.history_days, row.history_protect_before],
    ['plus', 5, 365, 0],
  )
  assert.equal(
    (await a.service.status(a.actor.account.id)).plan,
    'plus_monthly',
  )
  // Same interval (monthly): a downgrade stays billed with the next period (D7).
  const down = await a.service.preview(a.actor.account.id, 'cloud_monthly')
  assert.deepEqual(
    [down.charge, down.amount, down.billingDate],
    ['next_billing_period', '3200', '2026-12-01T00:00:00Z'],
  )
  assert.equal(
    requests.at(-1)?.body.proration_billing_mode,
    'prorated_next_billing_period',
  )
  assert.equal(requests.at(-1)?.body.on_payment_failure, undefined)
  await a.service.change(
    a.actor.account.id,
    'switch',
    'cloud_monthly',
    down.version,
  )
  row = await state(a.actor.account.id)
  assert.deepEqual(
    [row.tier, row.quota_bytes, row.device_limit, row.history_days],
    ['cloud', 104857600, 2, 30],
  )
  assert.ok(row.history_protect_before > 0)
  assert.equal(row.entitlement, 'active')
})

const configFault = (reason: string, rule?: string) => (error: unknown) =>
  error instanceof BillingConfigFault &&
  error.code === 'billing_not_configured' &&
  error.status === 503 &&
  error.reason === reason &&
  error.rule === rule &&
  error.message === 'billing_not_configured'
test('every billing config failure has a fixed sub-code and stays billing_not_configured for clients', () => {
  const cases: [string, Partial<Env>][] = [
    ['env_mismatch', { CLOUD_ENVIRONMENT: 'live' }],
    ['env_mismatch', { PADDLE_API_BASE: 'https://evil.invalid' }],
    ['api_key_missing', { PADDLE_API_KEY: undefined }],
    ['api_key_missing', { PADDLE_API_KEY: '' }],
    ['webhook_secret_missing', { PADDLE_WEBHOOK_SECRET: undefined }],
    ['webhook_secret_short', { PADDLE_WEBHOOK_SECRET: 'short-fixture' }],
    ['api_key_prefix', { PADDLE_API_KEY: 'pdl_live_apikey_fixture_only' }],
    ['client_token_invalid', { PADDLE_CLIENT_TOKEN: 'live_fixture' }],
    ['client_token_invalid', { PADDLE_CLIENT_TOKEN: undefined }],
    ['price_ids_missing', { PADDLE_PLUS_MONTHLY_PRICE_ID: undefined }],
    ['price_ids_invalid', { PADDLE_PLUS_MONTHLY_PRICE_ID: 'pri_UPPERCASE' }],
    ['price_ids_not_distinct', { PADDLE_PLUS_YEARLY_PRICE_ID: monthly }],
    ['limits_invalid', { PADDLE_PLUS_QUOTA_BYTES: '1' }],
    ['limits_invalid', { PADDLE_CLOUD_HISTORY_DAYS: 'thirty' }],
    ['limits_invalid', { PADDLE_GRACE_DAYS: '0' }],
    ['checkout_url_invalid', { PADDLE_CHECKOUT_URL: 'not a url' }],
    ['checkout_url_invalid', { PADDLE_CHECKOUT_URL: 'https://x.example/pay' }],
  ]
  for (const [reason, change] of cases)
    assert.throws(
      () => config({ ...env, ...change }),
      configFault(reason),
      `${reason}: ${Object.keys(change).join(',')}`,
    )
})
test('Paddle auth failures and each broken price rule have runtime sub-codes', async () => {
  const a = await account()
  authFail = true
  try {
    await assert.rejects(
      () => a.service.plans(),
      configFault('paddle_auth_failed'),
    )
  } finally {
    authFail = false
  }
  const rules: [string, Data][] = [
    ['status', { status: 'archived' }],
    ['interval', { billing_cycle: { interval: 'week', frequency: 1 } }],
    ['frequency', { billing_cycle: { interval: 'month', frequency: 3 } }],
    ['trial', { trial_period: { interval: 'day', frequency: 7 } }],
    ['amount', { unit_price: { amount: '2.99', currency_code: 'EUR' } }],
    ['currency', { unit_price: { amount: '299', currency_code: 'eur' } }],
  ]
  for (const [rule, override] of rules) {
    priceOverride = override
    try {
      await assert.rejects(
        () => a.service.plans(),
        configFault('paddle_price_check_failed', rule),
        rule,
      )
    } finally {
      priceOverride = null
    }
  }
})
test('scheduled jobs: a billing failure is one fixed-field event and maintenance still completes', async () => {
  const a = await account()
  await env.DB.prepare('UPDATE sessions SET expires_at=1 WHERE token_hash=?')
    .bind(await hash(a.token))
    .run()
  await env.DB.prepare(
    "INSERT INTO identity_limits(key_hash,window_start,attempts) VALUES('stale-fixture-window',1,1)",
  ).run()
  const logs: Record<string, string>[] = []
  const broken = { ...env, PADDLE_API_KEY: undefined }
  await scheduledJobs(broken, fetcher, (entry) => logs.push(entry))
  assert.deepEqual(logs, [
    { event: 'billing_scheduled', result: 'failed', reason: 'api_key_missing' },
  ])
  assert.equal(
    await env.DB.prepare('SELECT 1 FROM sessions WHERE token_hash=?')
      .bind(await hash(a.token))
      .first(),
    null,
  )
  assert.equal(
    await env.DB.prepare(
      "SELECT 1 FROM identity_limits WHERE key_hash='stale-fixture-window'",
    ).first(),
    null,
  )
  assert.ok(
    (
      await env.DB.prepare(
        'SELECT MAX(maintenance_at) AS m FROM accounts',
      ).first<{ m: number }>()
    )?.m,
  )
  const text = JSON.stringify(logs)
  for (const secret of [env.PADDLE_API_KEY!, env.PADDLE_WEBHOOK_SECRET!])
    assert.ok(!text.includes(secret))
})
test('scheduled billing reports ok once, pins the environment and checks all four prices', async () => {
  const logs: Record<string, string>[] = []
  const before = requests.filter((r) => r.path.startsWith('/prices/')).length
  await scheduledJobs(env, fetcher, (entry) => logs.push(entry))
  assert.deepEqual(logs, [{ event: 'billing_scheduled', result: 'ok' }])
  assert.equal(
    requests.filter((r) => r.path.startsWith('/prices/')).length - before,
    4,
  )
  assert.equal(
    (
      await env.DB.prepare(
        'SELECT environment FROM billing_environment WHERE singleton=1',
      ).first<{ environment: string }>()
    )?.environment,
    'sandbox',
  )
  // A price rule breaking in the catalog names the rule; maintenance still runs.
  priceOverride = { status: 'archived' }
  const failed: Record<string, string>[] = []
  try {
    await scheduledJobs(env, fetcher, (entry) => failed.push(entry))
  } finally {
    priceOverride = null
  }
  assert.deepEqual(failed, [
    {
      event: 'billing_scheduled',
      result: 'failed',
      reason: 'paddle_price_check_failed',
      rule: 'status',
    },
  ])
})
test('unexpected scheduled billing errors are reported by class name only', () => {
  const logs: Record<string, string>[] = []
  billingScheduled(
    new TypeError('detail with pdl_sdbx_apikey_secret'),
    (entry) => logs.push(entry),
  )
  const odd = new Error('message')
  odd.name = 'Name with spaces and secret'
  billingScheduled(odd, (entry) => logs.push(entry))
  billingScheduled(new Fault('billing_provider_unavailable', 503), (entry) =>
    logs.push(entry),
  )
  billingScheduled('a string', (entry) => logs.push(entry))
  assert.deepEqual(logs, [
    {
      event: 'billing_scheduled',
      result: 'failed',
      reason: 'other',
      error: 'TypeError',
    },
    {
      event: 'billing_scheduled',
      result: 'failed',
      reason: 'other',
      error: 'Error',
    },
    {
      event: 'billing_scheduled',
      result: 'failed',
      reason: 'billing_provider_unavailable',
    },
    {
      event: 'billing_scheduled',
      result: 'failed',
      reason: 'other',
      error: 'Error',
    },
  ])
})

// F14: every create-transaction outcome is classified with fixed fields only.
const paddleError = (status: number, code?: string) => () =>
  Response.json(code ? { error: { type: 'request_error', code } } : {}, {
    status,
  })
const thrown = (name: string) => () => {
  throw Object.assign(new Error('simulated'), { name })
}
async function attempt(
  a: Awaited<ReturnType<typeof account>>,
  override: (() => Response) | null,
) {
  const logs: Record<string, string>[] = []
  a.service.log = (entry) => logs.push(entry)
  createOverride = override
  let code = 'ok'
  try {
    await a.service.checkout(a.actor, 'cloud_monthly')
  } catch (error) {
    code = error instanceof Fault ? error.code : 'not_a_fault'
  } finally {
    createOverride = null
  }
  assert.equal(logs.length, 1)
  const { duration_ms, ...fixed } = logs[0]!
  // duration_ms is the Paddle create call's time, so only attempts that made one carry it.
  if (fixed.class === 'none') assert.equal(duration_ms, undefined)
  else assert.match(duration_ms ?? '', /^\d{1,6}$/)
  const rows = await env.DB.prepare(
    'SELECT state FROM billing_checkouts WHERE account_id=? ORDER BY created_at,rowid',
  )
    .bind(a.actor.account.id)
    .all<{ state: string }>()
  return { code, event: fixed, states: rows.results.map((r) => r.state) }
}

test('a definite Paddle rejection cancels the intent, returns a fixed code and allows a retry', async () => {
  const cases: [string, () => Response, string, string][] = [
    [
      'no default payment link',
      paddleError(400, 'transaction_default_checkout_url_not_set'),
      '400',
      'transaction_default_checkout_url_not_set',
    ],
    [
      'checkout domain not approved',
      paddleError(400, 'transaction_checkout_url_domain_is_not_approved'),
      '400',
      'transaction_checkout_url_domain_is_not_approved',
    ],
    ['key lacks permission', paddleError(403, 'forbidden'), '403', 'forbidden'],
    [
      'key rejected',
      paddleError(401, 'authentication_malformed'),
      '401',
      'authentication_malformed',
    ],
    [
      'rate limited',
      paddleError(429, 'too_many_requests'),
      '429',
      'too_many_requests',
    ],
    [
      'unlisted code shape',
      paddleError(400, 'Not-A-Code value'),
      '400',
      'other',
    ],
  ]
  for (const [label, override, status, code] of cases) {
    const a = await account()
    const failed = await attempt(a, override)
    assert.equal(failed.code, 'billing_checkout_rejected', label)
    assert.deepEqual(
      failed.event,
      {
        event: 'billing_checkout',
        result: 'rejected',
        class: 'rejected',
        status,
        paddle_code: code,
        reason: 'billing_checkout_rejected',
      },
      label,
    )
    assert.deepEqual(failed.states, ['canceled'], label)
    // Nothing was created, so the next attempt creates a transaction normally.
    const retry = await attempt(a, null)
    assert.equal(retry.code, 'ok', label)
    assert.deepEqual(
      retry.event,
      {
        event: 'billing_checkout',
        result: 'created',
        class: 'ok',
        status: '200',
        paddle_code: 'none',
      },
      label,
    )
    assert.deepEqual(retry.states, ['canceled', 'open'], label)
    assert.equal((await state(a.actor.account.id)).entitlement, 'free', label)
  }
})

test('timeout, network, 5xx and unreadable answers stay uncertain and block a second transaction', async () => {
  const cases: [string, () => Response, string, string, string][] = [
    ['timeout', thrown('TimeoutError'), 'timeout', '0', 'none'],
    ['abort', thrown('AbortError'), 'timeout', '0', 'none'],
    ['network', thrown('TypeError'), 'network', '0', 'none'],
    [
      'server error',
      paddleError(500, 'internal_error'),
      'server',
      '500',
      'internal_error',
    ],
    [
      'gateway without body',
      () => new Response('', { status: 502 }),
      'server',
      '502',
      'none',
    ],
    [
      '4xx without a code',
      () => new Response('<html>', { status: 400 }),
      'invalid_response',
      '400',
      'none',
    ],
    [
      'redirect',
      () => new Response(null, { status: 302 }),
      'invalid_response',
      '302',
      'none',
    ],
    [
      'success without an id',
      () => Response.json({ data: { status: 'draft' } }, { status: 201 }),
      'invalid_response',
      '201',
      'none',
    ],
  ]
  for (const [label, override, cls, status, code] of cases) {
    const a = await account(),
      before = requests.filter((r) => r.path === '/transactions').length
    const failed = await attempt(a, override)
    assert.equal(failed.code, 'billing_checkout_uncertain', label)
    assert.deepEqual(
      failed.event,
      {
        event: 'billing_checkout',
        result: 'uncertain',
        class: cls,
        status,
        paddle_code: code,
        reason: 'billing_checkout_uncertain',
      },
      label,
    )
    assert.deepEqual(failed.states, ['uncertain'], label)
    const blocked = await attempt(a, null)
    assert.equal(blocked.code, 'billing_checkout_uncertain', label)
    assert.deepEqual(blocked.event, {
      event: 'billing_checkout',
      result: 'blocked',
      class: 'none',
      reason: 'billing_checkout_uncertain',
    })
    assert.deepEqual(blocked.states, ['uncertain'], label)
    assert.equal(
      requests.filter((r) => r.path === '/transactions').length,
      before + 1,
      label,
    )
  }
})

test('checkout events carry no bodies, IDs or tokens; reuse is logged; create gets a longer timeout', async () => {
  const a = await account()
  const created = await attempt(a, null),
    reused = await attempt(a, null)
  assert.equal(created.event.result, 'created')
  assert.deepEqual(reused.event, {
    event: 'billing_checkout',
    result: 'reused',
    class: 'none',
  })
  const leaky = await account()
  const secretish = `${pid('txn')} ${leaky.token} ${pid('ctm')}`
  const failed = await attempt(leaky, () =>
    Response.json(
      {
        error: { code: secretish, detail: secretish },
        meta: { request_id: secretish },
      },
      { status: 400 },
    ),
  )
  assert.equal(failed.event.paddle_code, 'other')
  assert.ok(!JSON.stringify(failed.event).includes(leaky.token))
  assert.ok(!/txn_|ctm_|pri_/.test(JSON.stringify([created, reused, failed])))
  assert.ok(CREATE_TIMEOUT_MS >= 10000 && CREATE_TIMEOUT_MS < 30000)
})

test('create-transaction uses the default payment link; the configured checkout page is still validated and opened', async () => {
  const a = await account(),
    before = requests.length
  const link = await a.service.checkout(a.actor, 'cloud_monthly')
  const create = requests
    .slice(before)
    .filter((r) => r.path === '/transactions' && r.method === 'POST')
  assert.equal(create.length, 1)
  // Paddle uses the account's default payment link; no custom URL is sent.
  assert.deepEqual(create[0]!.body.checkout, { url: null })
  assert.ok(!JSON.stringify(create[0]!.body).includes('checkout.example'))
  const opened = new URL(String(link.url))
  assert.equal(opened.origin + opened.pathname, a.service.c.checkout)
  assert.match(opened.searchParams.get('_ptxn') ?? '', /^txn_/)
  for (const bad of [
    'not a url',
    'https://x.example/pay',
    'http://checkout.example/checkout',
  ])
    assert.throws(
      () => config({ ...env, PADDLE_CHECKOUT_URL: bad }),
      configFault('checkout_url_invalid'),
      bad,
    )
})

test('an event whose Paddle resource is missing is ignored only after three spaced 404s, never on the first', async () => {
  const service = new BillingService(env, fetcher),
    id = pid('evt')
  await env.DB.prepare(
    "INSERT INTO billing_events(id,environment,occurred_at,received_at,event_type,provider_id) VALUES(?,'sandbox',?,?,'subscription.updated',?)",
  )
    .bind(id, Date.now(), Date.now(), pid('sub'))
    .run()
  const row = () =>
    env.DB.prepare(
      'SELECT outcome,error_code,next_attempt FROM billing_events WHERE id=?',
    )
      .bind(id)
      .first<{
        outcome: string
        error_code: string | null
        next_attempt: number
      }>()
  const due = () =>
    env.DB.prepare('UPDATE billing_events SET next_attempt=0 WHERE id=?')
      .bind(id)
      .run()
  assert.equal(NOT_FOUND_LIMIT, 3)
  assert.ok(NOT_FOUND_SPACING_MS * (NOT_FOUND_LIMIT - 1) >= 30 * 60000)
  for (const seen of [1, 2]) {
    const before = Date.now()
    await service.drain()
    const r = (await row())!
    assert.equal(r.outcome, 'pending', `404 number ${seen} never ignores`)
    assert.equal(r.error_code, `billing_provider_not_found_${seen}`)
    assert.ok(r.next_attempt >= before + NOT_FOUND_SPACING_MS)
    // Not retried before the spacing has passed.
    await service.drain()
    assert.equal(
      (await row())!.error_code,
      `billing_provider_not_found_${seen}`,
    )
    await due()
  }
  await service.drain()
  assert.deepEqual(
    { ...(await row())!, next_attempt: 0 },
    {
      outcome: 'ignored',
      error_code: 'billing_provider_not_found',
      next_attempt: 0,
    },
  )
  // Any other error in between resets the count: the next 404 is the first again.
  await env.DB.prepare(
    "UPDATE billing_events SET outcome='pending',error_code='billing_provider_unavailable',next_attempt=0 WHERE id=?",
  )
    .bind(id)
    .run()
  await service.drain()
  assert.deepEqual(
    { outcome: (await row())!.outcome, error_code: (await row())!.error_code },
    { outcome: 'pending', error_code: 'billing_provider_not_found_1' },
  )
  await env.DB.prepare('DELETE FROM billing_events WHERE id=?').bind(id).run()
})

test('a signed but unusable webhook is kept for review with a fixed reason and answered 2xx; collisions are caught', async () => {
  const a = await account()
  const logs: Record<string, string>[] = []
  a.service.log = (entry) => logs.push(entry)
  const sub = pid('sub')
  const payload = (over: Data) =>
    JSON.stringify({
      event_id: pid('evt'),
      event_type: 'subscription.updated',
      occurred_at: new Date().toISOString(),
      data: { id: sub },
      ...over,
    })
  const cases: [string, string, string][] = [
    ['payload_not_json', 'not json at all', 'unknown'],
    [
      'event_id_invalid',
      payload({ event_id: 'evt_BAD' }),
      'subscription.updated',
    ],
    ['event_type_invalid', payload({ event_type: 'Not A Type' }), 'unknown'],
    [
      'occurred_at_invalid',
      payload({ occurred_at: 'yesterday' }),
      'subscription.updated',
    ],
    ['data_not_object', payload({ data: 'x' }), 'subscription.updated'],
    [
      'resource_id_invalid',
      payload({ data: { id: 'sub_BAD' } }),
      'subscription.updated',
    ],
    [
      'checkout_id_invalid',
      payload({
        data: { id: sub, custom_data: { shadow_checkout: 'not-a-uuid' } },
      }),
      'subscription.updated',
    ],
  ]
  const reviewRows = () =>
    env.DB.prepare(
      "SELECT error_code,COUNT(*) AS n FROM billing_events WHERE outcome='review' GROUP BY error_code",
    ).all<{ error_code: string; n: number }>()
  for (const [reason, raw, type] of cases) {
    logs.length = 0
    for (const attempt of [1, 2]) {
      const response = await a.service.receive(
        await signed({}, undefined, undefined, undefined, undefined, raw),
      )
      assert.equal(response.status, 202, `${reason} attempt ${attempt}`)
    }
    const rows = (await reviewRows()).results.find(
      (r) => r.error_code === reason,
    )
    assert.equal(rows?.n, 1, `${reason}: stored once across a redelivery`)
    assert.deepEqual(logs, [
      { event: 'billing_webhook', result: 'review', event_type: type, reason },
      { event: 'billing_webhook', result: 'review', event_type: type, reason },
    ])
  }
  // A normal event is stored, then recognised as a duplicate when redelivered.
  const event = pid('evt')
  logs.length = 0
  for (const delivery of [1, 2])
    assert.equal(
      (
        await a.service.receive(
          await signed({ id: sub }, 'subscription.updated', event),
        )
      ).status,
      202,
      `delivery ${delivery}`,
    )
  // The same event_id with another resource is a collision, kept for review.
  assert.equal(
    (
      await a.service.receive(
        await signed({ id: pid('sub') }, 'subscription.updated', event),
      )
    ).status,
    202,
  )
  assert.deepEqual(
    logs.map((l) => l.result),
    ['stored', 'duplicate', 'id_conflict'],
  )
  assert.equal(logs[2]!.reason, 'event_id_conflict')
  const original = await env.DB.prepare(
    'SELECT provider_id,outcome FROM billing_events WHERE id=?',
  )
    .bind(event)
    .first<{ provider_id: string; outcome: string }>()
  assert.deepEqual(original, { provider_id: sub, outcome: 'pending' })
  assert.equal(
    (await reviewRows()).results.find(
      (r) => r.error_code === 'event_id_conflict',
    )?.n,
    1,
  )
  // An unsigned delivery is still a 401, logged as rejected with its fixed code.
  logs.length = 0
  await assert.rejects(
    () =>
      a.service.receive(
        new Request('https://cloud.invalid/v1/billing/paddle/webhook', {
          method: 'POST',
          body: payload({}),
        }),
      ),
    (error: unknown) => error instanceof Fault && error.status === 401,
  )
  assert.deepEqual(logs, [
    {
      event: 'billing_webhook',
      result: 'rejected',
      event_type: 'unknown',
      reason: 'billing_invalid_signature',
    },
  ])
  assert.ok(!/evt_|sub_|txn_/.test(JSON.stringify(logs)))
  await env.DB.prepare(
    "DELETE FROM billing_events WHERE outcome='review' OR id=?",
  )
    .bind(event)
    .run()
})

test('preview and plan changes log Paddle status and code; a definite rejection returns billing_change_rejected', async () => {
  const a = await account(),
    s = await purchased(a)
  await receive(a, s)
  const logs: Record<string, string>[] = []
  a.service.log = (entry) => logs.push(entry)
  const fixed = () =>
    logs.map(({ duration_ms, ...rest }) => {
      assert.match(duration_ms ?? '', /^\d{1,6}$/)
      return rest
    })
  // Paddle refuses the preview: nothing changed, fixed client code, reason logged.
  previewOverride = () =>
    Response.json(
      { error: { code: 'subscription_update_not_allowed' } },
      { status: 400 },
    )
  try {
    await assert.rejects(
      () => a.service.preview(a.actor.account.id, 'cloud_yearly'),
      (error: unknown) =>
        error instanceof Fault &&
        error.code === 'billing_change_rejected' &&
        error.status === 502,
    )
    // A timeout is not a definite answer and keeps its own code.
    previewOverride = () => {
      throw Object.assign(new Error('simulated'), { name: 'TimeoutError' })
    }
    await assert.rejects(
      () => a.service.preview(a.actor.account.id, 'cloud_yearly'),
      /billing_provider_unavailable/,
    )
  } finally {
    previewOverride = null
  }
  // A successful preview and switch log ok with the last Paddle step.
  const preview = await a.service.preview(a.actor.account.id, 'cloud_yearly')
  await a.service.change(
    a.actor.account.id,
    'switch',
    'cloud_yearly',
    preview.version,
  )
  // A refused upgrade PATCH (payment declined) is rejected before anything changed.
  const up = await a.service.preview(a.actor.account.id, 'plus_yearly')
  failUpgrade = true
  try {
    await assert.rejects(
      () =>
        a.service.change(
          a.actor.account.id,
          'switch',
          'plus_yearly',
          up.version,
        ),
      /billing_change_rejected/,
    )
  } finally {
    failUpgrade = false
  }
  assert.deepEqual(fixed(), [
    {
      event: 'billing_change',
      operation: 'preview',
      result: 'rejected',
      class: 'rejected',
      status: '400',
      paddle_code: 'subscription_update_not_allowed',
      reason: 'billing_provider_rejected',
      step: 'preview',
    },
    {
      event: 'billing_change',
      operation: 'preview',
      result: 'failed',
      class: 'timeout',
      status: '0',
      paddle_code: 'none',
      reason: 'billing_provider_unavailable',
      step: 'preview',
    },
    {
      event: 'billing_change',
      operation: 'preview',
      result: 'ok',
      step: 'preview',
    },
    {
      event: 'billing_change',
      operation: 'switch',
      result: 'ok',
      step: 'reread',
    },
    {
      event: 'billing_change',
      operation: 'preview',
      result: 'ok',
      step: 'preview',
    },
    {
      event: 'billing_change',
      operation: 'switch',
      result: 'rejected',
      class: 'rejected',
      status: '400',
      paddle_code: 'subscription_payment_declined',
      reason: 'billing_provider_rejected',
      step: 'switch',
    },
  ])
  assert.ok(!/sub_|txn_|ctm_|pri_/.test(JSON.stringify(logs)))
})

test('D7: monthly and yearly switches within a tier are charged or credited now, keep the limits, and change nothing if payment fails', async () => {
  const a = await account(),
    s = await purchased(a, 'cloud_monthly')
  await receive(a, s)
  const limits = async () => {
    const row = await state(a.actor.account.id)
    return [row.tier, row.quota_bytes, row.device_limit, row.history_days]
  }
  const before = await limits()
  // Monthly to yearly: the immediate transaction is shown, and the payment rule is sent.
  const up = await a.service.preview(a.actor.account.id, 'cloud_yearly')
  assert.deepEqual(
    [up.charge, up.amount, up.credit, up.billingDate],
    ['now', '200', '0', null],
  )
  assert.deepEqual(
    [
      requests.at(-1)?.body.proration_billing_mode,
      requests.at(-1)?.body.on_payment_failure,
    ],
    ['prorated_immediately', 'prevent_change'],
  )
  // A declined payment changes nothing.
  failUpgrade = true
  try {
    await assert.rejects(
      () =>
        a.service.change(
          a.actor.account.id,
          'switch',
          'cloud_yearly',
          up.version,
        ),
      /billing_change_rejected/,
    )
  } finally {
    failUpgrade = false
  }
  assert.equal((await a.service.current(a.actor.account.id))?.plan, 'monthly')
  assert.deepEqual(await limits(), before)
  await a.service.change(
    a.actor.account.id,
    'switch',
    'cloud_yearly',
    up.version,
  )
  assert.equal((await a.service.current(a.actor.account.id))?.plan, 'yearly')
  assert.deepEqual(await limits(), before)
  // Yearly to monthly: Paddle credits the unused time; the preview reports it.
  previewOverride = () =>
    Response.json({
      data: {
        immediate_transaction: {
          details: {
            totals: {
              grand_total: '0',
              credit_to_balance: '2450',
              currency_code: 'EUR',
            },
          },
        },
        next_transaction: null,
      },
    })
  let down: Data
  try {
    down = await a.service.preview(a.actor.account.id, 'cloud_monthly')
  } finally {
    previewOverride = null
  }
  assert.deepEqual(
    [down.charge, down.amount, down.credit],
    ['now', '0', '2450'],
  )
  assert.equal(
    requests.at(-1)?.body.proration_billing_mode,
    'prorated_immediately',
  )
  await a.service.change(
    a.actor.account.id,
    'switch',
    'cloud_monthly',
    down.version,
  )
  assert.equal((await a.service.current(a.actor.account.id))?.plan, 'monthly')
  assert.deepEqual(await limits(), before)
})

test('F33: only the below-minimum refusal of an upgrade falls back to the next bill, and Plus applies only once Paddle shows it', async () => {
  const a = await account(),
    s = await purchased(a, 'cloud_monthly')
  await receive(a, s)
  const id = a.actor.account.id
  const logs: Record<string, string>[] = []
  a.service.log = (entry) => logs.push(entry)
  const modes = (preview: boolean) =>
    requests
      .filter(
        (r) => r.method === 'PATCH' && r.path.endsWith('/preview') === preview,
      )
      .map((r) => r.body.proration_billing_mode)
  // Any other refusal of the upgrade is refused as before, with no second ask.
  const asked = modes(true).length
  previewOverride = () =>
    Response.json(
      { error: { code: 'subscription_payment_declined' } },
      { status: 400 },
    )
  try {
    await assert.rejects(
      () => a.service.preview(id, 'plus_monthly'),
      /billing_change_rejected/,
    )
  } finally {
    previewOverride = null
  }
  assert.equal(modes(true).length, asked + 1)
  assert.deepEqual(logs.at(-1)?.class, 'rejected')
  belowMinimum = true
  try {
    // The exact code: asked again with next-period billing; the preview says so.
    const up = await a.service.preview(id, 'plus_monthly')
    assert.deepEqual(
      [up.charge, up.creditCovers, up.amount],
      ['next_billing_period', true, '3200'],
    )
    assert.deepEqual(modes(true).slice(-2), [
      'prorated_immediately',
      'prorated_next_billing_period',
    ])
    assert.deepEqual(
      [
        logs.at(-1)?.operation,
        logs.at(-1)?.result,
        logs.at(-1)?.class,
        logs.at(-1)?.paddle_code,
      ],
      ['preview', 'ok', 'fallback', BELOW_MINIMUM_CHARGE],
    )
    assert.equal((await state(id)).tier, 'cloud')
    // Paddle accepts the change but its subscription does not show Plus yet:
    // no Plus limits from the request alone.
    keepItems = true
    await a.service.change(id, 'switch', 'plus_monthly', up.version)
    assert.deepEqual(modes(false).slice(-2), [
      'prorated_immediately',
      'prorated_next_billing_period',
    ])
    const patch = requests
      .filter((r) => r.method === 'PATCH' && !r.path.endsWith('/preview'))
      .at(-1)!
    assert.equal(patch.body.on_payment_failure, undefined)
    assert.deepEqual(
      [logs.at(-1)?.operation, logs.at(-1)?.class, logs.at(-1)?.paddle_code],
      ['switch', 'fallback', BELOW_MINIMUM_CHARGE],
    )
    assert.deepEqual(
      [(await state(id)).tier, (await state(id)).history_days],
      ['cloud', 30],
    )
    // Once Paddle's subscription shows Plus, the backend reads it and applies it.
    keepItems = false
    const again = await a.service.preview(id, 'plus_monthly')
    await a.service.change(id, 'switch', 'plus_monthly', again.version)
    const row = await state(id)
    assert.deepEqual(
      [row.tier, row.device_limit, row.history_days],
      ['plus', 5, 365],
    )
  } finally {
    belowMinimum = false
    keepItems = false
  }
  assert.ok(!/sub_|txn_|ctm_/.test(JSON.stringify(logs)))
})
