import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { after, before, test } from 'node:test'
import { getPlatformProxy } from 'wrangler'
import type { Actor, Env } from '../src/types.ts'
import { authenticate, access, login as identityLogin } from '../src/auth.ts'
import dev from '../src/dev-worker.ts'
import production from '../src/worker.ts'
import { safe, hash } from '../src/http.ts'
import { SupabaseIdentityProvider } from '../src/identity/supabase.ts'
import { generateKeyPair, exportJWK, SignJWT } from 'jose'
import { api } from '../src/api.ts'
import {
  BillingService,
  billingRoute,
  ensureBillingDeletionSafe,
} from '../src/billing/service.ts'
import {
  config,
  object,
  PaddleBillingProvider,
  subscription,
  type Data,
  type Fetcher,
} from '../src/billing/paddle.ts'
import { checkoutPage } from '../src/billing/checkout-page.ts'
import { maintain } from '../src/maintenance.ts'

let env: Env,
  dispose: () => Promise<void>,
  serial = 0
const pid = (prefix: string) =>
  `${prefix}_${String(++serial).padStart(26, '0')}`
const monthly = pid('pri'),
  yearly = pid('pri')
const transactions = new Map<string, Data>(),
  subscriptions = new Map<string, Data>()
const requests: { path: string; method: string; body: Data }[] = []
let failCreate = false
const fetcher: Fetcher = async (input, options) => {
  const url = new URL(String(input)),
    path = url.pathname,
    method = options?.method ?? 'GET'
  assert.equal(url.origin, 'https://sandbox-api.paddle.com')
  assert.equal(options?.redirect, 'manual')
  const body = options?.body ? (JSON.parse(String(options.body)) as Data) : {}
  requests.push({ path, method, body })
  let data: unknown
  if (path.startsWith('/prices/')) {
    const price = path.split('/').at(-1)
    data = {
      id: price,
      status: 'active',
      trial_period: null,
      billing_cycle: {
        interval: price === monthly ? 'month' : 'year',
        frequency: 1,
      },
      unit_price: {
        amount: price === monthly ? '400' : '4000',
        currency_code: 'USD',
      },
    }
  } else if (path === '/transactions' && method === 'POST') {
    if (failCreate) throw Error('simulated uncertain network failure')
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
    if (s && path.endsWith('/preview'))
      return Response.json({
        data: {
          next_transaction: {
            details: { totals: { grand_total: '3200', currency_code: 'USD' } },
          },
        },
      })
    if (s && method !== 'GET') {
      if (path.endsWith('/cancel'))
        s.scheduled_change = {
          action: 'cancel',
          effective_at: (s.current_billing_period as Data).ends_at,
        }
      else if ('scheduled_change' in body)
        s.scheduled_change = body.scheduled_change
      else if (body.items)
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
    PADDLE_MONTHLY_PRICE_ID: monthly,
    PADDLE_YEARLY_PRICE_ID: yearly,
    PADDLE_CHECKOUT_URL: 'https://checkout.example/checkout',
    PADDLE_CLOUD_QUOTA_BYTES: '104857600',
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
async function purchased(a: Awaited<ReturnType<typeof account>>) {
  const checkout = await a.service.checkout(a.actor, 'monthly'),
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
    items: [{ quantity: 1, price: { id: monthly } }],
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
  await assert.rejects(() => live.init(), /environment_mismatch/)
})
test('forward migration preserves existing account/device/profile rows and billing constraints', async () => {
  const old = await state('preupgrade')
  assert.equal(old.entitlement, 'active')
  assert.equal(old.quota_bytes, 1000)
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
  await a.service.checkout(a.actor, 'monthly')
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
  const first = await a.service.checkout(a.actor, 'monthly'),
    second = await a.service.checkout(a.actor, 'monthly')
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
      plan: 'monthly',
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
      () => a.service.checkout(a.actor, 'monthly'),
      /uncertain/,
    )
  } finally {
    failCreate = false
  }
  await assert.rejects(
    () => a.service.checkout(a.actor, 'monthly'),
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
  const preview = await a.service.preview(a.actor.account.id, 'yearly')
  assert.equal(preview.amount, '3200')
  await assert.rejects(
    () => a.service.change(a.actor.account.id, 'switch', 'yearly', 'stale'),
    /preview_stale/,
  )
  await a.service.change(
    a.actor.account.id,
    'switch',
    'yearly',
    preview.version,
  )
  assert.equal((await a.service.current(a.actor.account.id))?.plan, 'yearly')
  assert.equal(
    requests.at(-2)?.body.proration_billing_mode,
    'prorated_next_billing_period',
  )
  const patches = requests.filter(
    (r) => r.method === 'PATCH' && !r.path.endsWith('/preview'),
  ).length
  await a.service.change(
    a.actor.account.id,
    'switch',
    'yearly',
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
    a.service.checkout(a.actor, 'monthly'),
    a.service.checkout(a.actor, 'monthly'),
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
