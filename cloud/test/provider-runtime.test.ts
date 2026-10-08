import assert from 'node:assert/strict'
import { test } from 'node:test'
import { build } from 'esbuild'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import { convertV4MiniflareOptions, Miniflare } from 'miniflare'

// Execute the production adapters inside workerd, not Node's fetch implementation.
// Request construction validates runtime options; all provider responses are synthetic.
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
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(),
      contents: `
        import { SupabaseIdentityProvider } from './src/identity/supabase.ts';
        import { PaddleApi } from './src/billing/paddle.ts';
        export default { async fetch(request) {
          const fixture = await request.json();
          const calls = [];
          const fetcher = async (url, init) => {
            const outbound = new Request(url, init);
            calls.push({path: new URL(outbound.url).pathname, redirect: outbound.redirect});
            if (outbound.redirect !== 'manual') throw Error('redirects must not forward credentials');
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
              }, fetcher);
              const identity = await provider.verify(fixture.proof);
              return Response.json({subject: identity.subject, calls});
            }
            const api = new PaddleApi({base: 'https://sandbox-api.paddle.com', apiKey: 'synthetic'}, fetcher);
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
  const runtime = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      compatibilityDate: '2026-10-02',
      script: bundle.outputFiles[0]!.text,
    }),
  )
  try {
    for (const scenario of [
      { kind: 'identity', count: 2, expected: { subject } },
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
      await t.test(
        `${scenario.kind}: ${scenario.redirectAt ?? 'success'}`,
        async () => {
          const response = await runtime.dispatchFetch('http://localhost', {
            method: 'POST',
            body: JSON.stringify({ ...scenario, issuer, subject, jwk, proof }),
          })
          const result = (await response.json()) as {
            calls: { redirect: string }[]
          }
          const { calls, ...outcome } = result
          assert.deepEqual(outcome, scenario.expected)
          assert.equal(calls.length, scenario.count)
          assert.ok(calls.every((call) => call.redirect === 'manual'))
        },
      )
    }
  } finally {
    await runtime.dispose()
  }
})
