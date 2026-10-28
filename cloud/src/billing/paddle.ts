import { bytes, Fault, hash, requireValue } from '../http.ts'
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
export type Tier = 'cloud' | 'plus'
export type Interval = 'monthly' | 'yearly'
export type PlanKey = `${Tier}_${Interval}`
export const PLAN_KEYS: readonly PlanKey[] = [
  'cloud_monthly',
  'cloud_yearly',
  'plus_monthly',
  'plus_yearly',
]
export interface Limits {
  quota: number
  devices: number
  historyDays: number
}
export interface Config {
  mode: 'sandbox' | 'live'
  base: string
  apiKey: string
  token: string
  webhook: string
  prices: Record<PlanKey, string>
  limits: Record<Tier, Limits>
  checkout: string
  grace: number
}
export function planKey(value: unknown): PlanKey {
  requireValue(PLAN_KEYS.includes(value as PlanKey), 'billing_invalid_plan')
  return value as PlanKey
}
export function tierOf(key: PlanKey): Tier {
  return key.startsWith('plus_') ? 'plus' : 'cloud'
}
export function intervalOf(key: PlanKey): Interval {
  return key.endsWith('_monthly') ? 'monthly' : 'yearly'
}
// Only the four configured prices map to a plan; anything else is unsupported.
export function planOf(c: Config, price: unknown): PlanKey | null {
  return PLAN_KEYS.find((key) => c.prices[key] === price) ?? null
}
// Why billing is not configured, as fixed sub-codes for operators. Clients only ever
// see billing_not_configured; values and lengths of secrets are never reported.
export const BILLING_CONFIG_REASONS = [
  'env_mismatch',
  'api_key_missing',
  'api_key_prefix',
  'webhook_secret_missing',
  'webhook_secret_short',
  'client_token_invalid',
  'price_ids_missing',
  'price_ids_invalid',
  'price_ids_not_distinct',
  'limits_invalid',
  'checkout_url_invalid',
  'paddle_auth_failed',
  'paddle_price_check_failed',
  'environment_pin_failed',
] as const
export type BillingConfigReason = (typeof BILLING_CONFIG_REASONS)[number]
export const PRICE_RULES = [
  'id',
  'status',
  'interval',
  'frequency',
  'trial',
  'amount',
  'currency',
] as const
export type PriceRule = (typeof PRICE_RULES)[number]
export class BillingConfigFault extends Fault {
  readonly reason: BillingConfigReason
  readonly rule?: PriceRule
  readonly httpStatus: number | null
  readonly paddleCode: string
  constructor(
    reason: BillingConfigReason,
    rule?: PriceRule,
    httpStatus: number | null = null,
    paddleCode = 'none',
  ) {
    super('billing_not_configured', 503)
    this.reason = reason
    this.rule = rule
    this.httpStatus = httpStatus
    this.paddleCode = paddleCode
  }
}
// How a Paddle request ended, as fixed fields only (never a body, ID or token).
// rejected: a 4xx carrying a Paddle error code, so nothing was created. timeout and
// network: no answer. server: a 5xx answer. invalid_response: any other answer
// (a 3xx, or a 4xx without an error code). Only "rejected" proves nothing was created.
export type ProviderClass =
  'rejected' | 'timeout' | 'network' | 'server' | 'invalid_response'
export function providerClass(
  status: number,
  paddleCode: string,
): ProviderClass {
  if (status >= 500) return 'server'
  return status >= 400 && paddleCode !== 'none'
    ? 'rejected'
    : 'invalid_response'
}
export class ProviderFault extends Fault {
  readonly providerClass: ProviderClass
  readonly httpStatus: number | null
  readonly paddleCode: string
  constructor(
    code: string,
    providerClass: ProviderClass,
    httpStatus: number | null = null,
    paddleCode = 'none',
  ) {
    super(code, 503)
    this.providerClass = providerClass
    this.httpStatus = httpStatus
    this.paddleCode = paddleCode
  }
}
// Paddle's documented error shape is {"error": {"code": "..."}}. Only a plain
// snake_case code is kept; another string is "other"; no readable code is "none".
async function paddleErrorCode(response: Response): Promise<string> {
  try {
    const raw = await bytes(
      new Request('https://bounded.invalid', {
        method: 'POST',
        body: response.body,
        duplex: 'half',
      } as RequestInit),
      16384,
    )
    const code = object(
      object(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw)))
        .error,
    ).code
    if (typeof code !== 'string' || !code) return 'none'
    return /^[a-z][a-z0-9_]{2,63}$/.test(code) ? code : 'other'
  } catch {
    return 'none'
  }
}
function need(
  condition: unknown,
  reason: BillingConfigReason,
): asserts condition {
  if (!condition) throw new BillingConfigFault(reason)
}
function limit(value: string | undefined, min: number, max: number): number {
  const n = Number(value)
  need(Number.isSafeInteger(n) && n >= min && n <= max, 'limits_invalid')
  return n
}
export function config(env: Env): Config {
  const mode = env.PADDLE_ENVIRONMENT
  need(
    (mode === 'sandbox' || mode === 'live') && mode === env.CLOUD_ENVIRONMENT,
    'env_mismatch',
  )
  const base =
    mode === 'sandbox'
      ? 'https://sandbox-api.paddle.com'
      : 'https://api.paddle.com'
  need(!env.PADDLE_API_BASE || env.PADDLE_API_BASE === base, 'env_mismatch')
  const apiKey = env.PADDLE_API_KEY,
    webhook = env.PADDLE_WEBHOOK_SECRET,
    token = env.PADDLE_CLIENT_TOKEN
  need(apiKey, 'api_key_missing')
  need(webhook, 'webhook_secret_missing')
  need(webhook.length >= 20, 'webhook_secret_short')
  need(
    apiKey.startsWith(
      mode === 'sandbox' ? 'pdl_sdbx_apikey_' : 'pdl_live_apikey_',
    ),
    'api_key_prefix',
  )
  need(
    token &&
      new RegExp(`^${mode === 'sandbox' ? 'test' : 'live'}_[a-zA-Z0-9]+$`).test(
        token,
      ),
    'client_token_invalid',
  )
  const configured = {
    cloud_monthly: env.PADDLE_CLOUD_MONTHLY_PRICE_ID,
    cloud_yearly: env.PADDLE_CLOUD_YEARLY_PRICE_ID,
    plus_monthly: env.PADDLE_PLUS_MONTHLY_PRICE_ID,
    plus_yearly: env.PADDLE_PLUS_YEARLY_PRICE_ID,
  }
  need(Object.values(configured).every(Boolean), 'price_ids_missing')
  need(
    Object.values(configured).every((id) => /^pri_[a-z0-9]{26}$/.test(id!)),
    'price_ids_invalid',
  )
  const prices = configured as Record<PlanKey, string>
  need(
    new Set(Object.values(prices)).size === PLAN_KEYS.length,
    'price_ids_not_distinct',
  )
  const limits: Record<Tier, Limits> = {
    cloud: {
      quota: limit(env.PADDLE_CLOUD_QUOTA_BYTES, 1, 1_099_511_627_776),
      devices: limit(env.PADDLE_CLOUD_DEVICE_LIMIT, 1, 100),
      historyDays: limit(env.PADDLE_CLOUD_HISTORY_DAYS, 1, 3660),
    },
    plus: {
      quota: limit(env.PADDLE_PLUS_QUOTA_BYTES, 1, 1_099_511_627_776),
      devices: limit(env.PADDLE_PLUS_DEVICE_LIMIT, 1, 100),
      historyDays: limit(env.PADDLE_PLUS_HISTORY_DAYS, 1, 3660),
    },
  }
  // Plus must never offer less than Cloud.
  need(
    limits.plus.quota >= limits.cloud.quota &&
      limits.plus.devices >= limits.cloud.devices &&
      limits.plus.historyDays >= limits.cloud.historyDays,
    'limits_invalid',
  )
  const grace = limit(env.PADDLE_GRACE_DAYS ?? '30', 1, 365)
  let checkout: URL | null = null
  try {
    checkout = new URL(env.PADDLE_CHECKOUT_URL ?? '')
  } catch {
    /* reported below */
  }
  need(
    checkout &&
      checkout.protocol === 'https:' &&
      !checkout.username &&
      !checkout.password &&
      !checkout.search &&
      !checkout.hash &&
      checkout.pathname === '/checkout',
    'checkout_url_invalid',
  )
  return {
    mode,
    base,
    apiKey,
    token,
    webhook,
    prices,
    limits,
    checkout: checkout.href,
    grace,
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
  need(row?.environment === c.mode, 'environment_pin_failed')
}
export type Fetcher = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>
export class PaddleApi {
  readonly config: Config
  // HTTP status of the last answered request, for fixed-field diagnostics.
  lastStatus: number | null = null
  private fetcher: Fetcher
  constructor(config: Config, fetcher: Fetcher = fetch) {
    this.config = config
    // Native workerd fetch cannot use the provider instance as its receiver.
    this.fetcher = (input, init) => fetcher(input, init)
  }
  async request(
    path: string,
    method = 'GET',
    body?: unknown,
    timeoutMs = 4000,
  ): Promise<Data> {
    requireValue(/^\/[a-z][a-z0-9_/?=&.-]*$/.test(path), 'billing_invalid_path')
    let response: Response
    this.lastStatus = null
    try {
      response = await this.fetcher(this.config.base + path, {
        method,
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
        headers: {
          Authorization: `Bearer ${this.config.apiKey}`,
          'Paddle-Version': '1',
          'Content-Type': 'application/json',
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
    } catch (error) {
      const name = error instanceof Error ? error.name : ''
      throw new ProviderFault(
        'billing_provider_unavailable',
        name === 'TimeoutError' || name === 'AbortError'
          ? 'timeout'
          : 'network',
      )
    }
    this.lastStatus = response.status
    if (!response.ok) {
      const code = await paddleErrorCode(response)
      if (response.status === 401 || response.status === 403)
        throw new BillingConfigFault(
          'paddle_auth_failed',
          undefined,
          response.status,
          code,
        )
      throw new ProviderFault(
        response.status === 429
          ? 'billing_provider_rate_limited'
          : 'billing_provider_rejected',
        providerClass(response.status, code),
        response.status,
        code,
      )
    }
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
  async data(
    path: string,
    method = 'GET',
    body?: unknown,
    timeoutMs?: number,
  ): Promise<Data> {
    return object((await this.request(path, method, body, timeoutMs)).data)
  }
  async price(plan: PlanKey): Promise<Data> {
    const id = this.config.prices[plan],
      interval = intervalOf(plan) === 'monthly' ? 'month' : 'year'
    const p = await this.data(`/prices/${id}`)
    const cycle = object(p.billing_cycle),
      amount = object(p.unit_price)
    // The first rule a configured price breaks names what to fix in the catalog.
    const broken = (
      [
        ['id', p.id === id],
        ['status', p.status === 'active'],
        ['interval', cycle.interval === interval],
        ['frequency', cycle.frequency === 1],
        ['trial', p.trial_period === null],
        [
          'amount',
          typeof amount.amount === 'string' && /^\d{1,12}$/.test(amount.amount),
        ],
        [
          'currency',
          typeof amount.currency_code === 'string' &&
            /^[A-Z]{3}$/.test(amount.currency_code),
        ],
      ] as const
    ).find(([, ok]) => !ok)
    if (broken)
      throw new BillingConfigFault('paddle_price_check_failed', broken[0])
    const tier = this.config.limits[tierOf(plan)]
    return {
      plan,
      tier: tierOf(plan),
      amount: amount.amount,
      currency: amount.currency_code,
      interval: cycle.interval,
      quotaBytes: tier.quota,
      deviceLimit: tier.devices,
      historyDays: tier.historyDays,
    }
  }
}

export interface Notification {
  id: string
  type: string
  occurred: number
  data: Data
}
// Signature check only: returns the verified raw body. Every failure is a 401.
export async function verifySignature(
  request: Request,
  c: Config,
  now = Date.now(),
): Promise<Uint8Array<ArrayBuffer>> {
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
  return raw
}

// Why a signed payload could not be used. Each names the failed check, never a value.
export type WebhookReviewReason =
  | 'payload_not_json'
  | 'event_id_invalid'
  | 'event_type_invalid'
  | 'occurred_at_invalid'
  | 'data_not_object'
  | 'resource_id_invalid'
  | 'checkout_id_invalid'
export type ParsedNotification =
  | { notification: Notification }
  | {
      reason: WebhookReviewReason
      eventId: string | null
      eventType: string | null
    }
// Payload checks after a valid signature. A failure is returned, not thrown, so a
// signed but unusable delivery can be stored for review and still answered 2xx.
export function parseNotification(
  raw: Uint8Array<ArrayBuffer>,
): ParsedNotification {
  let data: Data
  try {
    data = object(
      JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw)),
    )
  } catch {
    return { reason: 'payload_not_json', eventId: null, eventType: null }
  }
  const eventId =
    typeof data.event_id === 'string' &&
    /^evt_[a-z0-9]{26}$/.test(data.event_id)
      ? data.event_id
      : null
  const eventType =
    typeof data.event_type === 'string' &&
    /^[a-z_]{1,40}\.[a-z_]{1,40}$/.test(data.event_type)
      ? data.event_type
      : null
  const fail = (reason: WebhookReviewReason) => ({ reason, eventId, eventType })
  if (!eventId) return fail('event_id_invalid')
  if (!eventType) return fail('event_type_invalid')
  let occurred: number
  try {
    occurred = time(data.occurred_at)
  } catch {
    return fail('occurred_at_invalid')
  }
  let inner: Data
  try {
    inner = object(data.data)
  } catch {
    return fail('data_not_object')
  }
  return {
    notification: { id: eventId, type: eventType, occurred, data: inner },
  }
}

export async function verifyNotification(
  request: Request,
  c: Config,
  now = Date.now(),
): Promise<Notification> {
  const raw = await verifySignature(request, c, now)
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
  plan: Interval | 'unsupported'
  tier: Tier | 'unsupported'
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
  const key =
    first.quantity === 1 && data.collection_mode === 'automatic'
      ? planOf(c, price)
      : null
  const plan = key ? intervalOf(key) : 'unsupported',
    tier = key ? tierOf(key) : 'unsupported'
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
    tier,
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
