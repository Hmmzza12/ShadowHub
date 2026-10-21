import { createRemoteJWKSet, customFetch, jwtVerify } from 'jose'
import { retryRecovered } from '../diagnostics.ts'
import { bytes, Fault, requireValue } from '../http.ts'
import type { Env, IdentityProvider, IdentitySubject } from '../types.ts'

export type Fetcher = (input: string, init: RequestInit) => Promise<Response>
export interface AuthConfig {
  manualLinking: boolean
  provider: 'supabase'
  url: string
  issuer: string
  audience: string
  publishableKey: string
  environment: string
}

export function authConfig(env: Env): AuthConfig {
  const ref = env.SUPABASE_PROJECT_REF
  const url = `https://${ref}.supabase.co`
  requireValue(
    env.AUTH_PROVIDER === 'supabase' &&
      ref &&
      /^[a-z0-9]{20}$/.test(ref) &&
      env.SUPABASE_URL === url &&
      env.SUPABASE_JWT_ISSUER === `${url}/auth/v1` &&
      env.SUPABASE_JWT_AUDIENCE === 'authenticated' &&
      ['sandbox', 'live'].includes(env.CLOUD_ENVIRONMENT ?? '') &&
      /^sb_publishable_[A-Za-z0-9_-]{10,200}$/.test(
        env.SUPABASE_PUBLISHABLE_KEY ?? '',
      ),
    'identity_not_configured',
    503,
  )
  return {
    manualLinking: env.SUPABASE_MANUAL_LINKING === 'true',
    provider: 'supabase',
    url,
    issuer: `${url}/auth/v1`,
    audience: 'authenticated',
    publishableKey: env.SUPABASE_PUBLISHABLE_KEY!,
    environment: env.CLOUD_ENVIRONMENT!,
  }
}

function record(value: unknown): Record<string, unknown> {
  requireValue(
    value && typeof value === 'object' && !Array.isArray(value),
    'identity_invalid',
    401,
  )
  return value as Record<string, unknown>
}
function uuid(value: unknown): string {
  requireValue(
    typeof value === 'string' &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(
        value,
      ),
    'identity_invalid',
    401,
  )
  return value
}
export async function boundedJson(response: Response): Promise<unknown> {
  // Reuse the streaming bound; do not trust Content-Length from the provider.
  const request = new Request('https://identity.invalid', {
    method: 'POST',
    body: response.body,
    duplex: 'half',
  } as RequestInit)
  return JSON.parse(
    new TextDecoder('utf-8', { fatal: true }).decode(
      await bytes(request, 65_536),
    ),
  )
}

// Provider fetches time out per attempt. Worst case on /v1/login is two JWKS
// attempts plus /user (about 15 s), half of the desktop's 30 s request budget.
const ATTEMPT_MS = 5000
const JWKS_MAX_AGE = 600_000

export class SupabaseIdentityProvider implements IdentityProvider {
  readonly config: AuthConfig
  readonly fetcher: Fetcher
  private readonly keys: ReturnType<typeof createRemoteJWKSet>
  private readonly attemptMs: number
  private keysFetchedAt = 0
  constructor(
    config: AuthConfig,
    fetcher: Fetcher = fetch,
    options: { attemptMs?: number } = {},
  ) {
    this.config = config
    this.attemptMs = options.attemptMs ?? ATTEMPT_MS
    // Native workerd fetch cannot use the provider instance as its receiver.
    this.fetcher = (input, init) => fetcher(input, init)
    this.keys = createRemoteJWKSet(
      new URL(`${config.issuer}/.well-known/jwks.json`),
      {
        // Outer guard only; each attempt below carries its own timeout.
        timeoutDuration: 2 * this.attemptMs + 1000,
        cooldownDuration: 30_000,
        cacheMaxAge: JWKS_MAX_AGE,
        [customFetch]: async (url, options) => {
          // One retry, and only while this isolate has no fresh key set (cold start
          // or expiry). An unknown-kid reload of a fresh set never retries.
          const retry = Date.now() - this.keysFetchedAt >= JWKS_MAX_AGE
          let first: { category: string; duration: number } | undefined
          for (let attempt = 1; ; attempt++) {
            const started = Date.now()
            let response: Response
            try {
              // workerd supports manual, not error. Reject 3xx without following it.
              response = await fetcher(url, {
                ...options,
                redirect: 'manual',
                signal: AbortSignal.timeout(this.attemptMs),
              })
            } catch (error) {
              const failure = unavailable(error, 'jwks', Date.now() - started)
              if (retry && attempt === 1 && failure instanceof Fault) {
                first = {
                  category: failure.detail!.category,
                  duration: failure.detail!.duration_ms!,
                }
                if (first.category !== 'jwks_abort') continue
              }
              throw failure
            }
            if (response.status !== 200)
              throw new Fault('identity_unavailable', 503, {
                category: 'jwks_status',
                status: response.status,
                duration_ms: Date.now() - started,
              })
            const keys = Response.json(await boundedJson(response))
            this.keysFetchedAt = Date.now()
            if (first) retryRecovered('jwks', first.category, first.duration)
            return keys
          }
        },
      },
    )
  }
  async verify(proof: string): Promise<IdentitySubject> {
    requireValue(proof.length <= 16_384, 'identity_invalid', 401)
    try {
      const { payload, protectedHeader } = await jwtVerify(proof, this.keys, {
        algorithms: ['ES256', 'RS256'],
        issuer: this.config.issuer,
        audience: this.config.audience,
        clockTolerance: 30,
        requiredClaims: ['sub', 'exp', 'iat', 'session_id', 'aal'],
      })
      const now = Math.floor(Date.now() / 1000)
      requireValue(
        typeof protectedHeader.kid === 'string' &&
          protectedHeader.kid.length <= 128 &&
          typeof payload.iat === 'number' &&
          payload.iat <= now + 30 &&
          payload.exp! > now &&
          payload.exp! <= now + 86_400 &&
          payload.role === 'authenticated' &&
          (payload.aal === 'aal1' || payload.aal === 'aal2'),
        'identity_invalid',
        401,
      )
      const subject = uuid(payload.sub),
        sessionId = uuid(payload.session_id)
      // One retry for a timeout or network error only. /user is reached only after
      // the signature verified against the provider's keys, so probes cannot drive it.
      let response: Response | undefined
      let first: { category: string; duration: number } | undefined
      for (let attempt = 1; !response; attempt++) {
        const started = Date.now()
        try {
          response = await this.fetcher(`${this.config.issuer}/user`, {
            method: 'GET',
            redirect: 'manual',
            signal: AbortSignal.timeout(this.attemptMs),
            headers: {
              apikey: this.config.publishableKey,
              authorization: `Bearer ${proof}`,
            },
          })
        } catch (error) {
          const failure = unavailable(error, 'user', Date.now() - started)
          if (attempt === 1 && failure instanceof Fault) {
            first = {
              category: failure.detail!.category,
              duration: failure.detail!.duration_ms!,
            }
            if (first.category !== 'user_abort') continue
          }
          throw failure
        }
        if (response.status >= 500 || response.status === 429)
          throw new Fault('identity_unavailable', 503, {
            category: 'user_status',
            status: response.status,
            duration_ms: Date.now() - started,
          })
      }
      if (first) retryRecovered('user', first.category, first.duration)
      requireValue(response.ok, 'identity_invalid', 401)
      const user = record(await boundedJson(response))
      requireValue(
        user.id === subject &&
          typeof user.email === 'string' &&
          user.email.length <= 320 &&
          typeof user.email_confirmed_at === 'string' &&
          Number.isFinite(Date.parse(user.email_confirmed_at)) &&
          !user.is_anonymous,
        'identity_email_unverified',
        403,
      )
      const factors = Array.isArray(user.factors)
        ? user.factors.map(record)
        : []
      const methods = Array.isArray(user.identities)
        ? user.identities
            .map(record)
            .map((x) => x.provider)
            .filter(
              (x): x is string =>
                typeof x === 'string' && /^[a-z0-9_-]{1,40}$/.test(x),
            )
        : []
      const amr = Array.isArray(payload.amr) ? payload.amr.map(record) : []
      const enrolled = factors.some((x) => x.status === 'verified')
      // Only methods the desktop flows produce. Email-signup confirmation sessions
      // carry 'email/signup' (GoTrue PKCE flow state).
      const acceptedMethods =
        enrolled && payload.aal === 'aal2'
          ? ['totp']
          : ['password', 'oauth', 'otp', 'recovery', 'totp', 'email/signup']
      const times = amr
        .filter(
          (x) =>
            acceptedMethods.includes(String(x.method)) &&
            Number.isSafeInteger(x.timestamp) &&
            Number(x.timestamp) > 0 &&
            Number(x.timestamp) <= now + 30,
        )
        .map((x) => Number(x.timestamp))
      requireValue(times.length > 0, 'identity_invalid', 401)
      return {
        provider: 'supabase',
        issuer: this.config.issuer,
        subject,
        sessionId,
        email: user.email,
        emailVerified: true,
        displayName: null,
        assurance: payload.aal,
        authenticatedAt: Math.max(...times) * 1000,
        expiresAt: payload.exp! * 1000,
        methods: [...new Set(methods)].sort(),
        mfaEnrolled: enrolled,
      }
    } catch (error) {
      if (error instanceof Fault) throw error
      const name = error instanceof Error ? error.name : ''
      const category = (
        {
          TimeoutError: 'timeout',
          AbortError: 'abort',
          TypeError: 'type_error',
          JWKSTimeout: 'jwks_timeout',
        } as const
      )[name]
      if (category) throw new Fault('identity_unavailable', 503, { category })
      throw new Fault('identity_invalid', 401)
    }
  }
}

// Label a failed provider fetch by step and error name only, never by message.
// Response codes are unchanged: other errors still reach verify's own mapping.
function unavailable(
  error: unknown,
  step: 'jwks' | 'user',
  duration: number,
): unknown {
  const name = error instanceof Error ? error.name : ''
  const kind = (
    {
      TimeoutError: 'timeout',
      AbortError: 'abort',
      TypeError: 'fetch_error',
    } as const
  )[name]
  return kind
    ? new Fault('identity_unavailable', 503, {
        category: `${step}_${kind}`,
        duration_ms: duration,
      })
    : error
}

// One configured project per Worker isolate. No cache key or URL comes from a token.
let cached: { key: string; provider: SupabaseIdentityProvider } | undefined
export function productionIdentity(env: Env): SupabaseIdentityProvider {
  const config = authConfig(env),
    key = JSON.stringify(config)
  if (cached?.key !== key)
    cached = { key, provider: new SupabaseIdentityProvider(config) }
  return cached.provider
}
