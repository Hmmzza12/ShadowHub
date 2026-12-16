import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { after, before, test } from 'node:test'
import { generateKeyPair, exportJWK, SignJWT } from 'jose'
import { getPlatformProxy } from 'wrangler'
import {
  authConfig,
  SupabaseIdentityProvider,
  type Fetcher,
} from '../src/identity/supabase.ts'
import {
  enforceIdentity,
  requireRecent,
  revokeAll,
  revokeCurrent,
  revokeDevice,
} from '../src/identity/security.ts'
import { authenticate, login } from '../src/auth.ts'
import { safe } from '../src/http.ts'
import { api } from '../src/api.ts'
import { deleteProviderIdentities } from '../src/identity/deletion.ts'
import type { Env, IdentitySubject } from '../src/types.ts'

let env: Env, dispose: () => Promise<void>
const ref = 'abcdefghijklmnopqrst',
  issuer = `https://${ref}.supabase.co/auth/v1`
const subject = crypto.randomUUID(),
  sid = crypto.randomUUID()
const pair = await generateKeyPair('ES256'),
  next = await generateKeyPair('RS256')
const keys = [
  { ...(await exportJWK(pair.publicKey)), kid: 'one', alg: 'ES256' },
]
let user: Record<string, unknown>,
  fetches = 0,
  outage = false
const fetcher: Fetcher = async (url, init) => {
  assert.equal(init.redirect, 'manual')
  if (outage) throw new TypeError('synthetic network failure')
  if (url === `${issuer}/.well-known/jwks.json`) {
    fetches++
    return Response.json({ keys })
  }
  assert.equal(url, `${issuer}/user`)
  return Response.json(user)
}
let provider: SupabaseIdentityProvider
async function proof(
  overrides: Record<string, unknown> = {},
  key = pair.privateKey,
  kid = 'one',
  alg = 'ES256',
) {
  const now = Math.floor(Date.now() / 1000)
  return new SignJWT({
    sub: subject,
    iss: issuer,
    aud: 'authenticated',
    iat: now,
    exp: now + 3600,
    role: 'authenticated',
    session_id: sid,
    aal: 'aal1',
    amr: [{ method: 'password', timestamp: now }],
    ...overrides,
  })
    .setProtectedHeader({ alg, kid })
    .sign(key)
}
function request(token?: string, body?: unknown, path = '/v1/login') {
  return new Request(`https://cloud.example${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: token ? { authorization: `Bearer ${token}` } : {},
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
}
async function signIn(jwt: string, device = crypto.randomUUID()) {
  const response = await safe(() =>
    login(
      request(undefined, {
        proof: jwt,
        deviceId: device,
        deviceName: 'Synthetic PC',
        platform: 'windows',
      }),
      env,
      provider,
    ),
  )
  const body = (await response.json()) as {
    token: string
    accountId: string
    deviceId: string
    error?: string
  }
  assert.equal(response.status, 200, JSON.stringify(body))
  return body
}
before(async () => {
  const proxy = await getPlatformProxy<Env>({
    configPath: 'wrangler.dev.jsonc',
    persist: false,
    remoteBindings: false,
  })
  env = {
    ...proxy.env,
    AUTH_PROVIDER: 'supabase',
    SUPABASE_PROJECT_REF: ref,
    SUPABASE_URL: `https://${ref}.supabase.co`,
    SUPABASE_JWT_ISSUER: issuer,
    SUPABASE_JWT_AUDIENCE: 'authenticated',
    SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_synthetic_not_a_real_key',
    CLOUD_ENVIRONMENT: 'sandbox',
  }
  dispose = proxy.dispose
  for (const file of [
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
      new URL(`../migrations/${file}`, import.meta.url),
      'utf8',
    )
    await env.DB.exec(sql.replace(/^--.*$/gm, '').replace(/\r?\n/g, ' '))
    if (file === '0002_paddle.sql') {
      await env.DB.prepare(
        "INSERT INTO accounts(id,subject,created_at) VALUES('legacy-account','development:legacy',1)",
      ).run()
      await env.DB.prepare(
        "INSERT INTO devices(account_id,id,name,platform,created_at,last_seen) VALUES('legacy-account','legacy-device','Legacy','test',1,1)",
      ).run()
      await env.DB.prepare(
        "INSERT INTO sessions(token_hash,account_id,device_id,expires_at) VALUES('legacy-hash','legacy-account','legacy-device',9999999999999)",
      ).run()
    }
  }
  user = {
    id: subject,
    email: 'fixture@example.invalid',
    email_confirmed_at: '2026-01-01T00:00:00Z',
    identities: [{ provider: 'email' }, { provider: 'google' }],
    factors: [],
  }
  provider = new SupabaseIdentityProvider(authConfig(env), fetcher)
})
after(async () => {
  await dispose?.()
})

test('forward migration preserves legacy account/device/session data and adds identity indexes', async () => {
  const row = await env.DB.prepare(
    "SELECT * FROM sessions WHERE token_hash='legacy-hash'",
  ).first()
  assert.equal(row?.provider_session, null)
  assert.equal(row?.revoked, 0)
  assert.equal(row?.assurance, 'aal1')
  assert.equal(
    (
      await env.DB.prepare(
        "SELECT subject FROM accounts WHERE id='legacy-account'",
      ).first()
    )?.subject,
    'development:legacy',
  )
  const indexes = (
    await env.DB.prepare(
      "SELECT name FROM sqlite_master WHERE type='index'",
    ).all()
  ).results.map((x) => x.name)
  for (const name of [
    'sessions_provider',
    'sessions_device',
    'identity_limits_expiry',
    'identity_audit_expiry',
  ])
    assert.ok(indexes.includes(name))
})

test('configuration pins hosted project, asymmetric issuer and public key only', () => {
  assert.equal(authConfig(env).issuer, issuer)
  for (const change of [
    { SUPABASE_URL: 'http://127.0.0.1' },
    { SUPABASE_JWT_ISSUER: 'https://other.supabase.co/auth/v1' },
    { SUPABASE_PUBLISHABLE_KEY: 'sb_secret_not_allowed' },
    { AUTH_PROVIDER: 'fixture' },
    { CLOUD_ENVIRONMENT: 'unknown' },
  ])
    assert.throws(() => authConfig({ ...env, ...change }))
})
test('cryptographic verification and cached JWKS reject claims, signatures and algorithms', async () => {
  const verified = await provider.verify(await proof())
  assert.equal(verified.subject, subject)
  assert.deepEqual(verified.methods, ['email', 'google'])
  assert.equal(fetches, 1)
  for (const invalid of [
    { iss: 'https://wrong.supabase.co/auth/v1' },
    { aud: 'another' },
    { exp: 1 },
    { nbf: Math.floor(Date.now() / 1000) + 300 },
    { iat: Math.floor(Date.now() / 1000) + 300 },
    { sub: 'bad' },
    { session_id: 'bad' },
    { aal: 'aal9' },
    { role: 'service_role' },
    { amr: [] },
  ])
    await assert.rejects(provider.verify(await proof(invalid)))
  const badPair = await generateKeyPair('ES256')
  await assert.rejects(provider.verify(await proof({}, badPair.privateKey)))
  await assert.rejects(
    provider.verify(await proof({}, pair.privateKey, 'unknown')),
  )
  assert.equal(
    fetches,
    1,
    'unknown keys cannot cause a fetch storm during cooldown',
  )
  const hs = await new SignJWT({ sub: subject })
    .setProtectedHeader({ alg: 'HS256', kid: 'one' })
    .sign(new Uint8Array(32))
  await assert.rejects(provider.verify(hs))
})
test('accepted amr methods add email-signup confirmation and keep unknown methods rejected', async () => {
  const now = Math.floor(Date.now() / 1000)
  for (const method of [
    'password',
    'oauth',
    'otp',
    'recovery',
    'totp',
    'email/signup',
  ]) {
    const verified = await provider.verify(
      await proof({ amr: [{ method, timestamp: now }] }),
    )
    assert.equal(verified.authenticatedAt, now * 1000, method)
  }
  for (const method of [
    'magiclink',
    'invite',
    'email_change',
    'token_refresh',
    'anonymous',
    'sso/saml',
    'email/signup/extra',
    'unknown',
  ])
    await assert.rejects(
      provider.verify(await proof({ amr: [{ method, timestamp: now }] })),
      /identity_invalid/,
      method,
    )
  const factors = user.factors
  user.factors = [{ id: crypto.randomUUID(), status: 'verified' }]
  try {
    await assert.rejects(
      provider.verify(
        await proof({
          aal: 'aal2',
          amr: [{ method: 'email/signup', timestamp: now }],
        }),
      ),
      /identity_invalid/,
      'enrolled aal2 sessions still require totp',
    )
    assert.ok(
      await provider.verify(
        await proof({ aal: 'aal2', amr: [{ method: 'totp', timestamp: now }] }),
      ),
    )
  } finally {
    user.factors = factors
  }
})
test('provider verified email and outage fail closed without leaking provider payloads', async () => {
  user.email_confirmed_at = null
  await assert.rejects(
    provider.verify(await proof()),
    /identity_email_unverified/,
  )
  user.email_confirmed_at = '2026-01-01T00:00:00Z'
  outage = true
  await assert.rejects(provider.verify(await proof()), /identity_unavailable/)
  outage = false
})
test('key rotation supports multiple allowed signing algorithms with refreshed resolver', async () => {
  const rotated = {
    ...(await exportJWK(next.publicKey)),
    kid: 'two',
    alg: 'RS256',
  }
  const rotatedProvider = new SupabaseIdentityProvider(
    authConfig(env),
    async (url, init) =>
      url.endsWith('jwks.json')
        ? Response.json({ keys: [...keys, rotated] })
        : fetcher(url, init),
  )
  assert.equal(
    (
      await rotatedProvider.verify(
        await proof({}, next.privateKey, 'two', 'RS256'),
      )
    ).subject,
    subject,
  )
  assert.equal((await rotatedProvider.verify(await proof())).subject, subject)
})
test('stable subject preserves opaque account across verified email and linked method changes', async () => {
  const first = await signIn(await proof())
  user.email = 'renamed@example.invalid'
  const second = await signIn(await proof())
  assert.equal(first.accountId, second.accountId)
  const actor = await authenticate(request(first.token), env)
  assert.equal(actor.account.entitlement, 'free')
  const view = await api(request(first.token, undefined, '/v1/account'), env)
  const body = (await view.json()) as {
    wrapped_key: unknown
    identity: { email: string }
  }
  assert.equal(body.wrapped_key, null)
  assert.equal(body.identity.email, user.email)
  await assert.rejects(
    requireRecent(request(first.token), env, actor, provider),
    /identity_reauthentication_required/,
  )
  const recent = request(first.token)
  recent.headers.set('x-identity-proof', await proof())
  assert.ok(await requireRecent(recent, env, actor, provider))
  recent.headers.set(
    'x-identity-proof',
    await proof({
      amr: [
        { method: 'password', timestamp: Math.floor(Date.now() / 1000) - 600 },
      ],
    }),
  )
  await assert.rejects(
    requireRecent(recent, env, actor, provider),
    /identity_reauthentication_required/,
  )
})
test('exchange still rejects a missing or blank device name before any device or audit row', async () => {
  const count = async (table: string) =>
    (await env.DB.prepare(`SELECT count(*) AS n FROM ${table}`).first<{
      n: number
    }>())!.n
  const before = [await count('devices'), await count('identity_audit')]
  for (const deviceName of ['', '   ', undefined]) {
    const response = await safe(async () =>
      login(
        request(undefined, {
          proof: await proof(),
          deviceId: crypto.randomUUID(),
          deviceName,
          platform: 'windows',
        }),
        env,
        provider,
      ),
    )
    assert.equal(response.status, 400)
    assert.deepEqual(await response.json(), { error: 'invalid_request' })
  }
  assert.deepEqual(
    [await count('devices'), await count('identity_audit')],
    before,
  )
})
test('current logout blocks provider session replay under a new device ID', async () => {
  const session = await signIn(await proof())
  await revokeCurrent(env, await authenticate(request(session.token), env))
  await assert.rejects(
    authenticate(request(session.token), env),
    /session_expired_or_revoked/,
  )
  const identity = await provider.verify(await proof())
  await assert.rejects(
    enforceIdentity(env, session.accountId, identity),
    /identity_session_revoked/,
  )
})
test('MFA rejects AAL1 and revokes earlier weak sessions; AAL2 can exchange', async () => {
  const fresh = crypto.randomUUID()
  const weak = await signIn(await proof({ session_id: fresh }))
  user.factors = [{ factor_type: 'totp', status: 'verified' }]
  const denied = await safe(() =>
    login(request(undefined, { proof: '' }), env, provider),
  )
  assert.notEqual(denied.status, 200)
  const jwt = await proof({ session_id: fresh })
  const response = await safe(() =>
    login(
      request(undefined, {
        proof: jwt,
        deviceId: crypto.randomUUID(),
        deviceName: 'PC',
        platform: 'windows',
      }),
      env,
      provider,
    ),
  )
  assert.equal(response.status, 403)
  await assert.rejects(authenticate(request(weak.token), env))
  const strong = await signIn(
    await proof({
      session_id: fresh,
      aal: 'aal2',
      amr: [{ method: 'totp', timestamp: Math.floor(Date.now() / 1000) }],
    }),
  )
  assert.ok(await authenticate(request(strong.token), env))
})
test('device revocation is scoped and global logout prevents proof re-exchange', async () => {
  const strong = {
    aal: 'aal2',
    amr: [{ method: 'totp', timestamp: Math.floor(Date.now() / 1000) }],
  }
  const token = await proof({ session_id: crypto.randomUUID(), ...strong })
  const a = await signIn(token),
    b = await signIn(
      await proof({ session_id: crypto.randomUUID(), ...strong }),
    )
  const actor = await authenticate(request(a.token), env)
  await revokeDevice(env, actor, b.deviceId)
  await assert.rejects(authenticate(request(b.token), env))
  assert.ok(await authenticate(request(a.token), env))
  // Mint before revocation; this session has not yet been exchanged with SHADOW.
  const futureProof = await proof({
    session_id: crypto.randomUUID(),
    aal: 'aal2',
    amr: [{ method: 'totp', timestamp: Math.floor(Date.now() / 1000) + 30 }],
  })
  await revokeAll(env, actor)
  await assert.rejects(authenticate(request(a.token), env))
  await assert.rejects(
    enforceIdentity(env, a.accountId, await provider.verify(token)),
    /identity_session_revoked/,
  )
  // An unexchanged provider session can carry a timestamp ahead within allowed skew.
  await assert.rejects(
    enforceIdentity(env, a.accountId, await provider.verify(futureProof)),
    /identity_session_revoked/,
  )
})
test('exchange is pinned to the configured environment and persists no identity proofs', async () => {
  const value: IdentitySubject = await provider.verify(
    await proof({
      aal: 'aal2',
      amr: [{ method: 'totp', timestamp: Math.floor(Date.now() / 1000) }],
    }),
  )
  const { pinIdentity } = await import('../src/identity/security.ts')
  await assert.rejects(
    pinIdentity({ ...env, CLOUD_ENVIRONMENT: 'live' }, value),
    /identity_environment_mismatch/,
  )
  const rows = await env.DB.prepare('SELECT * FROM sessions').all()
  assert.ok(rows.results.length > 0)
  assert.ok(!JSON.stringify(rows).includes('eyJ'))
})

test('unknown kid refreshes after cooldown and cache expires without accepting a retired key', async (t) => {
  const start = Date.now()
  t.mock.timers.enable({ apis: ['Date'], now: start })
  let served = keys,
    requests = 0
  const rotating = new SupabaseIdentityProvider(
    authConfig(env),
    async (url, init) => {
      if (url.endsWith('jwks.json')) {
        requests++
        return Response.json({ keys: served })
      }
      return fetcher(url, init)
    },
  )
  const claims = () => ({
    aal: 'aal2',
    amr: [{ method: 'totp', timestamp: Math.floor(Date.now() / 1000) }],
  })
  try {
    await rotating.verify(await proof(claims()))
    served = [
      { ...(await exportJWK(next.publicKey)), kid: 'two', alg: 'RS256' },
    ]
    t.mock.timers.tick(31_000)
    await rotating.verify(
      await proof(claims(), next.privateKey, 'two', 'RS256'),
    )
    assert.equal(requests, 2)
    await assert.rejects(rotating.verify(await proof(claims())))
    t.mock.timers.tick(601_000)
    await rotating.verify(
      await proof(claims(), next.privateKey, 'two', 'RS256'),
    )
    assert.equal(requests, 3)
  } finally {
    t.mock.timers.reset()
  }
})
test('different subject with same verified email cannot cross account, device or recovery boundaries', async () => {
  const original = user.id
  const strong = {
    aal: 'aal2',
    amr: [{ method: 'totp', timestamp: Math.floor(Date.now() / 1000) }],
  }
  const firstSubject = crypto.randomUUID(),
    secondSubject = crypto.randomUUID()
  user.id = firstSubject
  const firstProof = await proof({
    ...strong,
    sub: firstSubject,
    session_id: crypto.randomUUID(),
  })
  const first = await signIn(firstProof)
  user.id = secondSubject
  const secondProof = await proof({
    ...strong,
    sub: secondSubject,
    session_id: crypto.randomUUID(),
  })
  const second = await signIn(secondProof)
  assert.notEqual(first.accountId, second.accountId)
  const actor = await authenticate(request(first.token), env)
  const foreign = request(first.token, {}, '/v1/auth/security/check')
  foreign.headers.set('x-identity-proof', secondProof)
  assert.equal((await safe(() => api(foreign, env, provider))).status, 403)
  await revokeDevice(env, actor, second.deviceId)
  assert.ok(await authenticate(request(second.token), env))
  const devices = await api(
    request(first.token, undefined, '/v1/devices'),
    env,
    provider,
  )
  assert.ok(!(await devices.text()).includes(second.deviceId))
  user.id = firstSubject
  const deletion = request(first.token, { confirm: true }, '/v1/account/delete')
  deletion.headers.set('x-identity-proof', firstProof)
  assert.equal(
    (await safe(() => api(deletion, env, provider))).status,
    503,
    'missing admin secret blocks before destruction',
  )
  assert.equal(
    (await authenticate(request(first.token), env)).account.status,
    'active',
  )
  user.id = original
})
test('explicit identity deletion waits for cloud cleanup, retries provider failure and never handles expiry alone', async () => {
  const account = crypto.randomUUID(),
    sub = crypto.randomUUID()
  await env.DB.prepare(
    "INSERT INTO accounts(id,subject,created_at,status) VALUES(?,?,1,'deleting')",
  )
    .bind(account, `delete-fixture:${sub}`)
    .run()
  await env.DB.prepare(
    'INSERT INTO account_identities(account_id,provider,issuer,subject,updated_at) VALUES(?,?,?,?,1)',
  )
    .bind(account, 'supabase', issuer, sub)
    .run()
  await env.DB.prepare('INSERT INTO identity_deletions(account_id) VALUES(?)')
    .bind(account)
    .run()
  const configured = {
    ...env,
    SUPABASE_SECRET_KEY: 'sb_secret_synthetic_not_real',
  }
  let calls = 0
  const admin: Fetcher = async (url, init) => {
    calls++
    assert.equal(url, `${issuer}/admin/users/${sub}`)
    assert.equal(init.method, 'DELETE')
    assert.equal(init.redirect, 'manual')
    return new Response(null, {
      status: calls === 1 ? 302 : 200,
      headers: calls === 1 ? { location: 'https://untrusted.invalid/' } : {},
    })
  }
  await deleteProviderIdentities(configured, admin)
  assert.equal(calls, 0)
  await env.DB.prepare("UPDATE accounts SET status='deleted' WHERE id=?")
    .bind(account)
    .run()
  await deleteProviderIdentities(configured, admin)
  assert.equal(calls, 1)
  assert.equal(
    (
      await env.DB.prepare(
        'SELECT state FROM identity_deletions WHERE account_id=?',
      )
        .bind(account)
        .first()
    )?.state,
    'pending',
  )
  await env.DB.prepare(
    'UPDATE identity_deletions SET retry_at=0 WHERE account_id=?',
  )
    .bind(account)
    .run()
  await deleteProviderIdentities(configured, admin)
  assert.equal(calls, 2)
  await deleteProviderIdentities(configured, admin)
  assert.equal(calls, 2)
  assert.equal(
    (
      await env.DB.prepare(
        'SELECT state FROM identity_deletions WHERE account_id=?',
      )
        .bind(account)
        .first()
    )?.state,
    'complete',
  )
})
