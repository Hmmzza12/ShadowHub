import assert from 'node:assert/strict'
import { test } from 'node:test'
import { build } from 'esbuild'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import { convertV4MiniflareOptions, Miniflare } from 'miniflare'

// Execute the production adapters inside workerd, not Node's fetch implementation.
// Both injected and default native fetch paths run; provider responses are synthetic.
// No network, real credentials, payment or identity deletion is involved.
test('Workers provider requests accept runtime options and reject redirects', async (t) => {
  const issuer = 'https://abcdefghijklmnopqrst.supabase.co/auth/v1'
  const subject = crypto.randomUUID()
  const pair = await generateKeyPair('ES256')
  const jwk = {
    ...(await exportJWK(pair.publicKey)),
    kid: 'runtime',
    alg: 'ES256',
  }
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
    amr: [{ method: 'oauth', timestamp: now }],
  })
    .setProtectedHeader({ alg: 'ES256', kid: 'runtime' })
    .sign(pair.privateKey)
  // Same claims under a key the JWKS does not publish (the sandbox invalid-signature probe).
  const stranger = await generateKeyPair('ES256')
  const unknownKidProof = await new SignJWT({
    sub: subject,
    iss: issuer,
    aud: 'authenticated',
    iat: now,
    exp: now + 3600,
    role: 'authenticated',
    session_id: crypto.randomUUID(),
    aal: 'aal1',
    amr: [{ method: 'email/signup', timestamp: now }],
  })
    .setProtectedHeader({ alg: 'ES256', kid: 'synthetic-probe' })
    .sign(stranger.privateKey)
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(),
      contents: `
        import { SupabaseIdentityProvider } from './src/identity/supabase.ts';
        import { PaddleApi } from './src/billing/paddle.ts';
        export default { async fetch(request) {
          const fixture = await request.json();
          const calls = [];
          let stalled = false;
          let userStalled = false;
          const fetcher = async (url, init) => {
            const outbound = new Request(url, init);
            calls.push({path: new URL(outbound.url).pathname, redirect: outbound.redirect});
            if (outbound.redirect !== 'manual') throw Error('redirects must not forward credentials');
            if (fixture.stallUserOnce && url.endsWith('/user') && !userStalled) {
              userStalled = true;
              await new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)));
            }
            if (fixture.stallJwksOnce && url.endsWith('/jwks.json') && !stalled) {
              stalled = true;
              // Honour the per-attempt signal like a hung connection would.
              await new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)));
            }
            if (url.endsWith(fixture.redirectAt ?? '/never'))
              return new Response(null, {status: 302, headers: {location: 'https://untrusted.invalid/'}});
            if (url.endsWith('/jwks.json')) return Response.json({keys: [fixture.jwk]});
            if (url.endsWith('/user')) return Response.json({
              id: fixture.subject, email: 'fixture@example.invalid',
              email_confirmed_at: '2026-01-01T00:00:00Z',
              identities: [{provider: 'google'}], factors: []
            });
            return Response.json({data: {id: 'synthetic'}});
          };
          try {
            if (fixture.kind === 'identity') {
              const provider = new SupabaseIdentityProvider({
                issuer: fixture.issuer, audience: 'authenticated',
                publishableKey: 'sb_publishable_synthetic_runtime',
              }, fixture.native ? undefined : fetcher, {attemptMs: fixture.attemptMs});
              const identity = await provider.verify(fixture.proof);
              return Response.json({subject: identity.subject, calls});
            }
            const api = new PaddleApi({base: 'https://sandbox-api.paddle.com', apiKey: 'synthetic'}, fixture.native ? undefined : fetcher);
            const data = await api.data('/prices');
            return Response.json({id: data.id, calls});
          } catch(error) {
            return Response.json({error: error.message, calls});
          }
        }};
      `,
    },
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'browser',
    target: 'es2023',
  })
  let redirectAt: string | undefined
  let stallJwksOnce = false
  let stallUserOnce = false
  const nativePaths: string[] = []
  const runtime = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      compatibilityDate: '2026-10-02',
      script: bundle.outputFiles[0]!.text,
      // Intercept below workerd's native fetch boundary, not by replacing fetch.
      // No request can reach a real identity or billing provider.
      outboundService: async (request) => {
        const url = new URL(request.url)
        nativePaths.push(url.pathname)
        assert.ok(
          [new URL(issuer).origin, 'https://sandbox-api.paddle.com'].includes(
            url.origin,
          ),
        )
        if (url.pathname.endsWith(redirectAt ?? '/never'))
          return Response.redirect('https://untrusted.invalid/', 302)
        if (url.pathname.endsWith('/jwks.json') && stallJwksOnce) {
          // First JWKS request outlives the per-attempt timeout; the retry is served.
          stallJwksOnce = false
          await new Promise((resolve) => setTimeout(resolve, 600))
        }
        if (url.pathname.endsWith('/jwks.json'))
          return Response.json({ keys: [jwk] })
        if (url.pathname.endsWith('/user') && stallUserOnce) {
          // First /user request outlives the per-attempt timeout; the retry is served.
          stallUserOnce = false
          await new Promise((resolve) => setTimeout(resolve, 600))
        }
        if (url.pathname.endsWith('/user'))
          return Response.json({
            id: subject,
            email: 'fixture@example.invalid',
            email_confirmed_at: '2026-01-01T00:00:00Z',
            identities: [{ provider: 'google' }],
            factors: [],
          })
        assert.equal(url.pathname, '/prices')
        return Response.json({ data: { id: 'synthetic' } })
      },
    }),
  )
  try {
    for (const scenario of [
      { kind: 'identity', count: 2, expected: { subject } },
      {
        kind: 'identity',
        stallUserOnce: true,
        attemptMs: 150,
        count: 3,
        expected: { subject },
      },
      {
        kind: 'identity',
        stallJwksOnce: true,
        attemptMs: 150,
        count: 3,
        expected: { subject },
      },
      {
        kind: 'identity',
        unknownKid: true,
        count: 1,
        expected: { error: 'identity_invalid' },
      },
      {
        kind: 'identity',
        redirectAt: '/jwks.json',
        count: 1,
        expected: { error: 'identity_unavailable' },
      },
      {
        kind: 'identity',
        redirectAt: '/user',
        count: 2,
        expected: { error: 'identity_invalid' },
      },
      { kind: 'paddle', count: 1, expected: { id: 'synthetic' } },
      {
        kind: 'paddle',
        redirectAt: '/prices',
        count: 1,
        expected: { error: 'billing_provider_rejected' },
      },
    ]) {
      for (const native of [false, true])
        await t.test(
          `${native ? 'native' : 'injected'} ${scenario.kind}: ${scenario.redirectAt ?? ('unknownKid' in scenario ? 'unknown kid' : 'stallJwksOnce' in scenario ? 'jwks stalls once' : 'stallUserOnce' in scenario ? 'user stalls once' : 'success')}`,
          async () => {
            redirectAt = scenario.redirectAt
            stallJwksOnce = 'stallJwksOnce' in scenario
            stallUserOnce = 'stallUserOnce' in scenario
            nativePaths.length = 0
            const response = await runtime.dispatchFetch('http://localhost', {
              method: 'POST',
              body: JSON.stringify({
                ...scenario,
                native,
                issuer,
                subject,
                jwk,
                proof: 'unknownKid' in scenario ? unknownKidProof : proof,
              }),
            })
            const result = (await response.json()) as {
              calls: { redirect: string }[]
            }
            const { calls, ...outcome } = result
            assert.deepEqual(outcome, scenario.expected)
            assert.equal(
              native ? nativePaths.length : calls.length,
              scenario.count,
            )
            assert.ok(calls.every((call) => call.redirect === 'manual'))
          },
        )
    }
  } finally {
    await runtime.dispose()
  }
})
