import { bytes, Fault, hash, integer, requireValue } from '../http.ts'
import type { BillingProvider, EntitlementEvent, Env } from '../types.ts'

export type Data = Record<string, unknown>
export function object(value: unknown): Data {
  requireValue(
    value && typeof value === 'object' && !Array.isArray(value),
    'billing_invalid_provider_data',
    502,
  )
  return value as Data
}
export function paddleId(value: unknown, prefix: string): string {
  requireValue(
    typeof value === 'string' &&
      new RegExp(`^${prefix}_[a-z0-9]{26}$`).test(value),
    'billing_invalid_provider_id',
    502,
  )
  return value
}
export function time(value: unknown): number {
  requireValue(
    typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T.*Z$/.test(value),
    'billing_invalid_provider_time',
    502,
  )
  const result = Date.parse(value)
  requireValue(
    Number.isSafeInteger(result) && result > 0,
    'billing_invalid_provider_time',
    502,
  )
  return result
}
export interface Config {
  mode: 'sandbox' | 'live'
  base: string
  apiKey: string
  token: string
  webhook: string
  monthly: string
  yearly: string
  checkout: string
  quota: number
  grace: number
}
export function config(env: Env): Config {
  const mode = env.PADDLE_ENVIRONMENT
  requireValue(
    (mode === 'sandbox' || mode === 'live') && mode === env.CLOUD_ENVIRONMENT,
    'billing_not_configured',
    503,
  )
  const base =
    mode === 'sandbox'
      ? 'https://sandbox-api.paddle.com'
      : 'https://api.paddle.com'
  requireValue(
    !env.PADDLE_API_BASE || env.PADDLE_API_BASE === base,
    'billing_environment_mismatch',
    503,
  )
  requireValue(
    env.PADDLE_API_KEY &&
      env.PADDLE_WEBHOOK_SECRET &&
      env.PADDLE_WEBHOOK_SECRET.length >= 20,
    'billing_not_configured',
    503,
  )
  requireValue(
    env.PADDLE_API_KEY.startsWith(
      mode === 'sandbox' ? 'pdl_sdbx_apikey_' : 'pdl_live_apikey_',
    ),
    'billing_environment_mismatch',
    503,
  )
  requireValue(
    env.PADDLE_CLIENT_TOKEN &&
      new RegExp(`^${mode === 'sandbox' ? 'test' : 'live'}_[a-zA-Z0-9]+$`).test(
        env.PADDLE_CLIENT_TOKEN,
      ),
    'billing_environment_mismatch',
    503,
  )
  const monthly = paddleId(env.PADDLE_MONTHLY_PRICE_ID, 'pri')
  const yearly = paddleId(env.PADDLE_YEARLY_PRICE_ID, 'pri')
  requireValue(monthly !== yearly, 'billing_not_configured', 503)
  let checkout: URL
  try {
    checkout = new URL(env.PADDLE_CHECKOUT_URL ?? '')
  } catch {
    throw new Fault('billing_not_configured', 503)
  }
  requireValue(
    checkout.protocol === 'https:' &&
      !checkout.username &&
      !checkout.password &&
      !checkout.search &&
      !checkout.hash &&
      checkout.pathname === '/checkout',
    'billing_invalid_checkout_url',
    503,
  )
  return {
    mode,
    base,
    apiKey: env.PADDLE_API_KEY,
    token: env.PADDLE_CLIENT_TOKEN,
    webhook: env.PADDLE_WEBHOOK_SECRET,
    monthly,
    yearly,
    checkout: checkout.href,
    quota: integer(Number(env.PADDLE_CLOUD_QUOTA_BYTES), 1, 1_099_511_627_776),
    grace: integer(Number(env.PADDLE_GRACE_DAYS ?? 30), 1, 365),
  }
}
export async function pinEnvironment(env: Env, c: Config): Promise<void> {
  await env.DB.prepare(
    'INSERT INTO billing_environment(singleton,environment) VALUES(1,?) ON CONFLICT(singleton) DO NOTHING',
  )
    .bind(c.mode)
    .run()
  const row = await env.DB.prepare(
    'SELECT environment FROM billing_environment WHERE singleton=1',
  ).first<{ environment: string }>()
  requireValue(row?.environment === c.mode, 'billing_environment_mismatch', 503)
}
export type Fetcher = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>
export class PaddleApi {
  readonly config: Config
  private fetcher: Fetcher
  constructor(config: Config, fetcher: Fetcher = fetch) {
    this.config = config
    // Native workerd fetch cannot use the provider instance as its receiver.
    this.fetcher = (input, init) => fetcher(input, init)
  }
  async request(path: string, method = 'GET', body?: unknown): Promise<Data> {
    requireValue(/^\/[a-z][a-z0-9_/?=&.-]*$/.test(path), 'billing_invalid_path')
    let response: Response
    try {
      response = await this.fetcher(this.config.base + path, {
        method,
        redirect: 'manual',
        signal: AbortSignal.timeout(4000),
        headers: {
          Authorization: `Bearer ${this.config.apiKey}`,
          'Paddle-Version': '1',
          'Content-Type': 'application/json',
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
    } catch {
      throw new Fault('billing_provider_unavailable', 503)
    }
    requireValue(
      response.ok,
      response.status === 429
        ? 'billing_provider_rate_limited'
        : 'billing_provider_rejected',
      503,
    )
    // Bound responses too; do not return payment/customer payloads to the desktop.
    const raw = await bytes(
      new Request('https://bounded.invalid', {
        method: 'POST',
        body: response.body,
        duplex: 'half',
      } as RequestInit),
      524288,
    )
    try {
      return object(
        JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw)),
      )
    } catch {
      throw new Fault('billing_invalid_provider_data', 502)
    }
  }
  async data(path: string, method = 'GET', body?: unknown): Promise<Data> {
    return object((await this.request(path, method, body)).data)
  }
  async price(plan: 'monthly' | 'yearly'): Promise<Data> {
    const p = await this.data(
      `/prices/${plan === 'monthly' ? this.config.monthly : this.config.yearly}`,
    )
    const cycle = object(p.billing_cycle),
      amount = object(p.unit_price)
    requireValue(
      p.id ===
        (plan === 'monthly' ? this.config.monthly : this.config.yearly) &&
        p.status === 'active' &&
        cycle.frequency === 1 &&
        cycle.interval === (plan === 'monthly' ? 'month' : 'year') &&
        p.trial_period === null,
      'billing_unsupported_price',
      409,
    )
    requireValue(
      typeof amount.amount === 'string' &&
        /^\d{1,12}$/.test(amount.amount) &&
        typeof amount.currency_code === 'string' &&
        /^[A-Z]{3}$/.test(amount.currency_code),
      'billing_invalid_price',
      502,
    )
    return {
      plan,
      amount: amount.amount,
      currency: amount.currency_code,
      interval: cycle.interval,
    }
  }
}

export interface Notification {
  id: string
  type: string
  occurred: number
  data: Data
}
export async function verifyNotification(
  request: Request,
  c: Config,
  now = Date.now(),
): Promise<Notification> {
  const header = request.headers.get('Paddle-Signature') ?? ''
  requireValue(header.length <= 2048, 'billing_invalid_signature', 401)
  const parts = header.split(';').map((x) => x.trim().split('='))
  const timestamps = parts.filter((p) => p[0] === 'ts').map((p) => p[1])
  const signatures = parts.filter((p) => p[0] === 'h1').map((p) => p[1])
  requireValue(
    timestamps.length === 1 &&
      /^\d{10}$/.test(timestamps[0] ?? '') &&
      signatures.length > 0 &&
      signatures.length <= 4 &&
      signatures.every((s) => /^[0-9a-f]{64}$/.test(s ?? '')),
    'billing_invalid_signature',
    401,
  )
  const stamp = timestamps[0]!
  requireValue(
    Math.abs(now / 1000 - Number(stamp)) <= 5,
    'billing_expired_signature',
    401,
  )
  const raw = await bytes(request, 262144)
  const prefix = new TextEncoder().encode(`${stamp}:`),
    signed = new Uint8Array(prefix.length + raw.length)
  signed.set(prefix)
  signed.set(raw, prefix.length)
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(c.webhook),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['verify'],
  )
  let valid = false
  for (const signature of signatures) {
    const sig = Uint8Array.from(signature!.match(/../g)!, (x) =>
      Number.parseInt(x, 16),
    )
    valid = (await crypto.subtle.verify('HMAC', key, sig, signed)) || valid
  }
  requireValue(valid, 'billing_invalid_signature', 401)
  let data: Data
  try {
    data = object(
      JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw)),
    )
  } catch {
    throw new Fault('billing_invalid_payload')
  }
  return {
    id: paddleId(data.event_id, 'evt'),
    type: String(data.event_type),
    occurred: time(data.occurred_at),
    data: object(data.data),
  }
}

export interface Subscription {
  id: string
  customer: string
  price: string
  plan: 'monthly' | 'yearly' | 'unsupported'
  status: string
  periodStart: number | null
  periodEnd: number
  cancelAtEnd: boolean
  version: number
  digest: string
  state: EntitlementEvent['state']
  data: Data
}
export async function subscription(
  data: Data,
  c: Config,
  previousEnd = 0,
): Promise<Subscription> {
  const id = paddleId(data.id, 'sub'),
    customer = paddleId(data.customer_id, 'ctm')
  requireValue(
    ['active', 'trialing', 'past_due', 'paused', 'canceled'].includes(
      String(data.status),
    ),
    'billing_unknown_status',
    502,
  )
  const items = Array.isArray(data.items) ? data.items : []
  const first = items.length === 1 ? object(items[0]) : {},
    price = first.price ? String(object(first.price).id) : ''
  const plan =
    first.quantity === 1 && data.collection_mode === 'automatic'
      ? price === c.monthly
        ? 'monthly'
        : price === c.yearly
          ? 'yearly'
          : 'unsupported'
      : 'unsupported'
  const period = data.current_billing_period
    ? object(data.current_billing_period)
    : null
  const periodStart = period ? time(period.starts_at) : null
  const version = time(data.updated_at)
  let periodEnd = period ? time(period.ends_at) : previousEnd
  const status = String(data.status),
    change = data.scheduled_change ? object(data.scheduled_change) : null
  const cancelAtEnd = change?.action === 'cancel'
  if (status === 'canceled' && data.canceled_at)
    periodEnd = Math.min(
      periodEnd || time(data.canceled_at),
      time(data.canceled_at),
    )
  if (status === 'paused' && data.paused_at)
    periodEnd = Math.min(
      periodEnd || time(data.paused_at),
      time(data.paused_at),
    )
  // Failed renewal does not extend the paid period to the unpaid future cycle.
  if (status === 'past_due') periodEnd = previousEnd || periodStart || version
  let state: EntitlementEvent['state'] =
    status === 'active'
      ? cancelAtEnd
        ? 'cancelled'
        : 'active'
      : status === 'trialing'
        ? 'free'
        : 'grace'
  if (plan === 'unsupported') state = 'suspended'
  requireValue(
    status !== 'active' || (periodStart !== null && periodEnd > periodStart),
    'billing_invalid_period',
    502,
  )
  const facts = {
    id,
    customer,
    price,
    plan,
    status,
    periodStart,
    periodEnd,
    cancelAtEnd,
    version,
    state,
  }
  return {
    ...facts,
    digest: await hash(JSON.stringify(facts)),
    data,
  } as Subscription
}

// Provider fulfills the existing contract; transactional persistence is owned by
// the billing service so mapping, receipt and entitlement cannot partially commit.
export class PaddleBillingProvider implements BillingProvider<Notification> {
  private config: Config
  constructor(config: Config) {
    this.config = config
  }
  async verify(request: Request): Promise<Notification> {
    return verifyNotification(request, this.config)
  }
}
