import assert from 'node:assert/strict'
import { test } from 'node:test'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import { identityUnavailable, routeLabel } from '../src/diagnostics.ts'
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
const proof = await new SignJWT({
  sub: subject,
  iss: issuer,
  aud: 'authenticated',
  iat: now,
  exp: now + 3600,
  role: 'authenticated',
  session_id: crypto.randomUUID(),
  aal: 'aal1',
  amr: [{ method: 'recovery', timestamp: now }],
})
  .setProtectedHeader({ alg: 'ES256', kid: 'diag' })
  .sign(pair.privateKey)
const user = {
  id: subject,
  email: 'fixture@example.invalid',
  email_confirmed_at: '2026-01-01T00:00:00Z',
  identities: [{ provider: 'email' }],
  factors: [],
}
const ALLOWED = ['event', 'route', 'category', 'status']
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
function provider(jwks: () => Promise<Response>, me: () => Promise<Response>) {
  const fetcher: Fetcher = async (url) =>
    url.endsWith('/.well-known/jwks.json') ? jwks() : me()
  return new SupabaseIdentityProvider(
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
}
const keys = async () => Response.json({ keys: [jwk] })
const ok = async () => Response.json(user)

test('the identity_unavailable log line only ever carries fixed fields and vocabulary', () => {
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
      { category: 'user_status', status: 503 },
      { category: proof, status: 200.5 },
      { category: 'fixture@example.invalid', status: 9999 },
    ])
      identityUnavailable(path, detail as never, (entry) => entries.push(entry))
  assert.equal(entries.length, 16)
  for (const entry of entries) {
    for (const key of Object.keys(entry)) assert.ok(ALLOWED.includes(key), key)
    assert.equal(entry.event, 'identity_unavailable')
    assert.match(
      String(entry.route),
      /^(\/v1\/[a-z/-]+|\/v1\/devices\/:id\/revoke|other)$/,
    )
    assert.ok(
      !('status' in entry) ||
        (Number.isInteger(entry.status) && Number(entry.status) < 600),
    )
    const text = JSON.stringify(entry)
    for (const secret of [...forbidden, 'leak.invalid', '3f2a9c1e'])
      assert.ok(!text.includes(secret), secret)
  }
  assert.equal(routeLabel('/v1/devices/abc/revoke'), '/v1/devices/:id/revoke')
  assert.equal(routeLabel('/v1/auth/security/check'), '/v1/auth/security/check')
  assert.equal(routeLabel('/v1/profiles'), 'other')
})

test('provider failures log one categorised line; other failures log nothing and keep their codes', async (t) => {
  const cases: [
    string,
    () => Promise<Response>,
    () => Promise<Response>,
    number,
    string,
    Record<string, unknown> | null,
  ][] = [
    [
      'jwks status',
      async () => new Response('down', { status: 503 }),
      ok,
      503,
      'identity_unavailable',
      { category: 'jwks_status', status: 503 },
    ],
    [
      'jwks timeout',
      async () => {
        throw named('TimeoutError')
      },
      ok,
      503,
      'identity_unavailable',
      { category: 'jwks_timeout' },
    ],
    [
      'jwks network',
      async () => {
        throw new TypeError('Network connection lost')
      },
      ok,
      503,
      'identity_unavailable',
      { category: 'jwks_fetch_error' },
    ],
    [
      'user 503',
      keys,
      async () => new Response('', { status: 503 }),
      503,
      'identity_unavailable',
      { category: 'user_status', status: 503 },
    ],
    [
      'user 429',
      keys,
      async () => new Response('', { status: 429 }),
      503,
      'identity_unavailable',
      { category: 'user_status', status: 429 },
    ],
    [
      'user timeout',
      keys,
      async () => {
        throw named('TimeoutError')
      },
      503,
      'identity_unavailable',
      { category: 'user_timeout' },
    ],
    [
      'user abort',
      keys,
      async () => {
        throw named('AbortError')
      },
      503,
      'identity_unavailable',
      { category: 'user_abort' },
    ],
    [
      'user network',
      keys,
      async () => {
        throw new TypeError('Illegal invocation')
      },
      503,
      'identity_unavailable',
      { category: 'user_fetch_error' },
    ],
    [
      'user 401 unchanged',
      keys,
      async () => new Response('', { status: 401 }),
      401,
      'identity_invalid',
      null,
    ],
    [
      'other error name unchanged',
      keys,
      async () => {
        throw named('Error')
      },
      401,
      'identity_invalid',
      null,
    ],
    ['success', keys, ok, 200, '', null],
  ]
  for (const [label, jwks, me, status, code, expected] of cases) {
    const warn = t.mock.method(console, 'warn', () => {})
    const response = await safe(async () => {
      await provider(jwks, me).verify(proof)
      return Response.json({ verified: true })
    }, '/v1/auth/security/check')
    assert.equal(response.status, status, label)
    if (code)
      assert.equal(
        ((await response.json()) as { error: string }).error,
        code,
        label,
      )
    if (expected) {
      assert.equal(warn.mock.callCount(), 1, label)
      const [entry] = warn.mock.calls[0].arguments as [Record<string, unknown>]
      assert.deepEqual(
        entry,
        {
          event: 'identity_unavailable',
          route: '/v1/auth/security/check',
          ...expected,
        },
        label,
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

test('safe() without a route never logs', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {})
  const response = await safe(async () => {
    await provider(keys, async () => new Response('', { status: 503 })).verify(
      proof,
    )
    return Response.json({})
  })
  assert.equal(response.status, 503)
  assert.equal(warn.mock.callCount(), 0)
})
