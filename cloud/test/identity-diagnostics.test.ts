import assert from 'node:assert/strict'
import { test } from 'node:test'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import {
  identityUnavailable,
  retryRecovered,
  routeLabel,
} from '../src/diagnostics.ts'
import { safe } from '../src/http.ts'
import {
  SupabaseIdentityProvider,
  type Fetcher,
} from '../src/identity/supabase.ts'

const issuer = 'https://abcdefghijklmnopqrst.supabase.co/auth/v1'
const subject = crypto.randomUUID()
const pair = await generateKeyPair('ES256')
const jwk = { ...(await exportJWK(pair.publicKey)), kid: 'diag', alg: 'ES256' }
const now = Math.floor(Date.now() / 1000)
const claims = {
  sub: subject,
  iss: issuer,
  aud: 'authenticated',
  iat: now,
  exp: now + 3600,
  role: 'authenticated',
  session_id: crypto.randomUUID(),
  aal: 'aal1',
  amr: [{ method: 'recovery', timestamp: now }],
}
const proof = await new SignJWT(claims)
  .setProtectedHeader({ alg: 'ES256', kid: 'diag' })
  .sign(pair.privateKey)
const stranger = await generateKeyPair('ES256')
const unknownKidProof = await new SignJWT(claims)
  .setProtectedHeader({ alg: 'ES256', kid: 'synthetic-probe' })
  .sign(stranger.privateKey)
const user = {
  id: subject,
  email: 'fixture@example.invalid',
  email_confirmed_at: '2026-01-01T00:00:00Z',
  identities: [{ provider: 'email' }],
  factors: [],
}
const ALLOWED = ['event', 'route', 'category', 'status', 'duration_ms']
const forbidden = [
  proof,
  'abcdefghijklmnopqrst',
  'fixture@example.invalid',
  'Bearer',
  'sb_publishable',
]

function named(name: string) {
  const error = new Error(
    'synthetic provider detail https://leak.invalid/x?code=c0de',
  )
  error.name = name
  return error
}
type Step = (attempt: number, init: RequestInit) => Promise<Response>
function provider(jwks: Step, me: Step) {
  const calls = {
    jwks: 0,
    user: 0,
    signals: [] as AbortSignal[],
    userSignals: [] as AbortSignal[],
  }
  const fetcher: Fetcher = async (url, init) => {
    if (url.endsWith('/.well-known/jwks.json')) {
      calls.signals.push(init.signal!)
      assert.ok(!init.signal!.aborted, 'each attempt starts with a live signal')
      return jwks(++calls.jwks, init)
    }
    calls.userSignals.push(init.signal!)
    assert.ok(
      !init.signal!.aborted,
      'each /user attempt starts with a live signal',
    )
    return me(++calls.user, init)
  }
  const instance = new SupabaseIdentityProvider(
    {
      manualLinking: false,
      provider: 'supabase',
      url: 'https://abcdefghijklmnopqrst.supabase.co',
      issuer,
      audience: 'authenticated',
      publishableKey: 'sb_publishable_synthetic_not_a_real_key',
      environment: 'sandbox',
    },
    fetcher,
  )
  return { instance, calls }
}
const keys: Step = async () => Response.json({ keys: [jwk] })
const ok: Step = async () => Response.json(user)
const fail =
  (error: () => Error): Step =>
  async () => {
    throw error()
  }
const once =
  (error: () => Error): Step =>
  async (attempt, init) => {
    if (attempt === 1) throw error()
    return keys(attempt, init)
  }

test('diagnostic log lines only ever carry fixed fields and vocabulary', () => {
  const entries: Record<string, string | number>[] = []
  const hostile = [
    `/v1/login?proof=${proof}`,
    '/v1/devices/3f2a9c1e-0000-4000-8000-000000000000/revoke',
    'https://leak.invalid/fixture@example.invalid',
    '',
  ]
  for (const path of hostile)
    for (const detail of [
      undefined,
      { category: 'user_status', status: 503, duration_ms: 1234 },
      { category: proof, status: 200.5, duration_ms: -1 },
      { category: 'fixture@example.invalid', status: 9999, duration_ms: 1e9 },
      { category: 'jwks_timeout', duration_ms: 12.5 },
    ])
      identityUnavailable(path, detail as never, (entry) => entries.push(entry))
  for (const [step, category, duration] of [
    ['jwks', 'jwks_timeout', 5001],
    ['user', proof, Number.NaN],
    [proof, 'fixture@example.invalid', '42'],
  ])
    retryRecovered(step, category, duration, (entry) => entries.push(entry))
  assert.equal(entries.length, 23)
  for (const entry of entries) {
    for (const key of Object.keys(entry)) assert.ok(ALLOWED.includes(key), key)
    assert.match(
      String(entry.event),
      /^identity_(unavailable|jwks_retry|user_retry)$/,
    )
    if (entry.event === 'identity_unavailable')
      assert.match(
        String(entry.route),
        /^(\/v1\/[a-z/-]+|\/v1\/devices\/:id\/revoke|other)$/,
      )
    else assert.ok(!('route' in entry))
    assert.ok(
      !('status' in entry) ||
        (Number.isInteger(entry.status) && Number(entry.status) < 600),
    )
    assert.ok(
      !('duration_ms' in entry) ||
        (Number.isInteger(entry.duration_ms) &&
          Number(entry.duration_ms) >= 0 &&
          Number(entry.duration_ms) <= 600_000),
    )
    const text = JSON.stringify(entry)
    for (const secret of [...forbidden, 'leak.invalid', '3f2a9c1e'])
      assert.ok(!text.includes(secret), secret)
  }
  assert.equal(entries[1].duration_ms, 1234)
  assert.ok(!('duration_ms' in entries[2]) && !('duration_ms' in entries[4]))
  assert.equal(entries[20].duration_ms, 5001)
  assert.ok(!('duration_ms' in entries[21]) && !('duration_ms' in entries[22]))
  assert.equal(routeLabel('/v1/devices/abc/revoke'), '/v1/devices/:id/revoke')
  assert.equal(routeLabel('/v1/auth/security/check'), '/v1/auth/security/check')
  assert.equal(routeLabel('/v1/profiles'), 'other')
})

test('provider failures log one categorised, timed line; other failures log nothing and keep their codes', async (t) => {
  const cases: [
    string,
    Step,
    Step,
    number,
    string,
    Record<string, unknown> | null,
    { jwks: number; user: number },
  ][] = [
    [
      'jwks status (not retried)',
      async () => new Response('down', { status: 503 }),
      ok,
      503,
      'identity_unavailable',
      { category: 'jwks_status', status: 503 },
      { jwks: 1, user: 0 },
    ],
    [
      'jwks timeout twice (one retry)',
      fail(() => named('TimeoutError')),
      ok,
      503,
      'identity_unavailable',
      { category: 'jwks_timeout' },
      { jwks: 2, user: 0 },
    ],
    [
      'jwks network twice (one retry)',
      fail(() => new TypeError('Network connection lost')),
      ok,
      503,
      'identity_unavailable',
      { category: 'jwks_fetch_error' },
      { jwks: 2, user: 0 },
    ],
    [
      'jwks abort (not retried)',
      fail(() => named('AbortError')),
      ok,
      503,
      'identity_unavailable',
      { category: 'jwks_abort' },
      { jwks: 1, user: 0 },
    ],
    [
      'user 503 (not retried)',
      keys,
      async () => new Response('', { status: 503 }),
      503,
      'identity_unavailable',
      { category: 'user_status', status: 503 },
      { jwks: 1, user: 1 },
    ],
    [
      'user 429',
      keys,
      async () => new Response('', { status: 429 }),
      503,
      'identity_unavailable',
      { category: 'user_status', status: 429 },
      { jwks: 1, user: 1 },
    ],
    [
      'user timeout twice (one retry)',
      keys,
      fail(() => named('TimeoutError')),
      503,
      'identity_unavailable',
      { category: 'user_timeout' },
      { jwks: 1, user: 2 },
    ],
    [
      'user abort (not retried)',
      keys,
      fail(() => named('AbortError')),
      503,
      'identity_unavailable',
      { category: 'user_abort' },
      { jwks: 1, user: 1 },
    ],
    [
      'user network twice (one retry)',
      keys,
      fail(() => new TypeError('Illegal invocation')),
      503,
      'identity_unavailable',
      { category: 'user_fetch_error' },
      { jwks: 1, user: 2 },
    ],
    [
      'user 401 unchanged',
      keys,
      async () => new Response('', { status: 401 }),
      401,
      'identity_invalid',
      null,
      { jwks: 1, user: 1 },
    ],
    [
      'other error name unchanged',
      keys,
      fail(() => named('Error')),
      401,
      'identity_invalid',
      null,
      { jwks: 1, user: 1 },
    ],
    ['success', keys, ok, 200, '', null, { jwks: 1, user: 1 }],
  ]
  for (const [label, jwks, me, status, code, expected, count] of cases) {
    const warn = t.mock.method(console, 'warn', () => {})
    const { instance, calls } = provider(jwks, me)
    const response = await safe(async () => {
      await instance.verify(proof)
      return Response.json({ verified: true })
    }, '/v1/auth/security/check')
    assert.equal(response.status, status, label)
    assert.deepEqual(
      { jwks: calls.jwks, user: calls.user },
      count,
      `${label}: calls`,
    )
    if (calls.signals.length === 2)
      assert.notEqual(calls.signals[0], calls.signals[1], label)
    if (calls.userSignals.length === 2)
      assert.notEqual(calls.userSignals[0], calls.userSignals[1], label)
    if (code)
      assert.equal(
        ((await response.json()) as { error: string }).error,
        code,
        label,
      )
    if (expected) {
      assert.equal(warn.mock.callCount(), 1, label)
      const [entry] = warn.mock.calls[0].arguments as [Record<string, unknown>]
      const { duration_ms, ...rest } = entry
      assert.deepEqual(
        rest,
        {
          event: 'identity_unavailable',
          route: '/v1/auth/security/check',
          ...expected,
        },
        label,
      )
      assert.ok(
        Number.isInteger(duration_ms) && Number(duration_ms) >= 0,
        `${label}: duration_ms`,
      )
      const text = JSON.stringify(warn.mock.calls[0].arguments)
      for (const secret of [
        ...forbidden,
        'leak.invalid',
        'code=',
        'Illegal',
        'Network',
      ])
        assert.ok(!text.includes(secret), `${label}: ${secret}`)
    } else assert.equal(warn.mock.callCount(), 0, label)
    warn.mock.restore()
  }
})

test('a cold JWKS timeout or network error recovers on its single retry and is logged', async (t) => {
  for (const [label, first, category] of [
    ['timeout', () => named('TimeoutError'), 'jwks_timeout'],
    [
      'network',
      () => new TypeError('Network connection lost'),
      'jwks_fetch_error',
    ],
  ] as const) {
    const warn = t.mock.method(console, 'warn', () => {})
    const { instance, calls } = provider(once(first), ok)
    const verified = await instance.verify(proof)
    assert.equal(verified.subject, subject, label)
    assert.equal(calls.jwks, 2, label)
    assert.notEqual(calls.signals[0], calls.signals[1], label)
    assert.equal(warn.mock.callCount(), 1, label)
    const [entry] = warn.mock.calls[0].arguments as [Record<string, unknown>]
    assert.deepEqual(Object.keys(entry).sort(), [
      'category',
      'duration_ms',
      'event',
    ])
    assert.equal(entry.event, 'identity_jwks_retry')
    assert.equal(entry.category, category)
    warn.mock.restore()
  }
})

test('a /user timeout or network error recovers on its single retry and is logged', async (t) => {
  for (const [label, first, category] of [
    ['timeout', () => named('TimeoutError'), 'user_timeout'],
    [
      'network',
      () => new TypeError('Network connection lost'),
      'user_fetch_error',
    ],
  ] as const) {
    const warn = t.mock.method(console, 'warn', () => {})
    const { instance, calls } = provider(keys, async (attempt, init) => {
      if (attempt === 1) throw first()
      return ok(attempt, init)
    })
    const verified = await instance.verify(proof)
    assert.equal(verified.subject, subject, label)
    assert.deepEqual(
      { jwks: calls.jwks, user: calls.user },
      { jwks: 1, user: 2 },
    )
    assert.notEqual(calls.userSignals[0], calls.userSignals[1], label)
    assert.equal(warn.mock.callCount(), 1, label)
    const [entry] = warn.mock.calls[0].arguments as [Record<string, unknown>]
    assert.deepEqual(Object.keys(entry).sort(), [
      'category',
      'duration_ms',
      'event',
    ])
    assert.equal(entry.event, 'identity_user_retry')
    assert.equal(entry.category, category)
    const text = JSON.stringify(entry)
    for (const secret of forbidden) assert.ok(!text.includes(secret), secret)
    warn.mock.restore()
  }
})

test('an unknown key id never triggers a retry once the key set is fresh', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const warn = t.mock.method(console, 'warn', () => {})
  let reload: 'ok' | 'timeout' = 'ok'
  const { instance, calls } = provider(async (attempt, init) => {
    if (attempt > 1 && reload === 'timeout') throw named('TimeoutError')
    return keys(attempt, init)
  }, ok)
  await instance.verify(proof)
  assert.equal(calls.jwks, 1)
  // Within the 30 s cooldown an unknown kid causes no fetch at all.
  await assert.rejects(instance.verify(unknownKidProof), /identity_invalid/)
  assert.equal(calls.jwks, 1)
  // After the cooldown it reloads exactly once, without a retry, even if that fails.
  t.mock.timers.tick(31_000)
  await assert.rejects(instance.verify(unknownKidProof), /identity_invalid/)
  assert.equal(calls.jwks, 2)
  t.mock.timers.tick(31_000)
  reload = 'timeout'
  await assert.rejects(instance.verify(unknownKidProof), /identity_unavailable/)
  assert.equal(calls.jwks, 3)
  assert.equal(warn.mock.callCount(), 0)
})

test('safe() without a route never logs', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {})
  const { instance } = provider(
    keys,
    async () => new Response('', { status: 503 }),
  )
  const response = await safe(async () => {
    await instance.verify(proof)
    return Response.json({})
  })
  assert.equal(response.status, 503)
  assert.equal(warn.mock.callCount(), 0)
})
