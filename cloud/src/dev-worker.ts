// Separate local entrypoint, never imported by worker.ts or the production bundle.
import { api } from './api.ts'
import { applyEntitlement, authenticate, login } from './auth.ts'
import { Fault, integer, json, reply, requireValue, safe } from './http.ts'
import { maintain } from './maintenance.ts'
import type { Account, Env, IdentityProvider } from './types.ts'
import {
  BillingService,
  billingRoute,
  scheduledBilling,
} from './billing/service.ts'
import { checkoutPage } from './billing/checkout-page.ts'

const identity: IdentityProvider = {
  async verify(proof) {
    requireValue(
      /^fixture-[a-z0-9-]{1,40}$/.test(proof),
      'unknown_fixture',
      401,
    )
    return {
      provider: 'development',
      issuer: 'loopback-fixture',
      subject: proof,
      email: null,
      emailVerified: true,
      displayName: null,
      assurance: 'aal1',
      sessionId: crypto.randomUUID(),
      authenticatedAt: Date.now(),
      expiresAt: Date.now() + 3_600_000,
      methods: [],
      mfaEnrolled: false,
    }
  },
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    return safe(async () => {
      const url = new URL(request.url)
      requireValue(
        env.PADDLE_ENVIRONMENT !== 'live',
        'local_development_only',
        403,
      )
      requireValue(
        ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) &&
          !request.headers.has('origin'),
        'local_development_only',
        403,
      )
      if (url.pathname === '/checkout' && request.method === 'GET')
        return checkoutPage(env)
      if (url.pathname === '/dev/login' && request.method === 'POST')
        return login(request, env, identity)
      if (url.pathname === '/dev/entitlement' && request.method === 'POST') {
        requireValue(
          !env.PADDLE_ENVIRONMENT,
          'fixture_entitlement_disabled',
          403,
        )
        const actor = await authenticate(request, env)
        const body = await json(request)
        requireValue(typeof body.state === 'string')
        await applyEntitlement(env, {
          id:
            typeof body.eventId === 'string'
              ? body.eventId
              : crypto.randomUUID(),
          account: actor.account.id,
          version: integer(body.version, 1, Number.MAX_SAFE_INTEGER),
          state: body.state as Account['entitlement'],
          periodEnd: integer(body.periodEnd, 0, Number.MAX_SAFE_INTEGER),
          quota: integer(body.quota, 0, 1_099_511_627_776),
          graceDays: integer(body.graceDays ?? 30, 1, 365),
          ...(body.tier === 'cloud' || body.tier === 'plus'
            ? { tier: body.tier }
            : {}),
          ...(body.deviceLimit === undefined
            ? {}
            : { deviceLimit: integer(body.deviceLimit, 0, 100) }),
          ...(body.historyDays === undefined
            ? {}
            : { historyDays: integer(body.historyDays, 1, 3660) }),
        })
        return reply({ accepted: true })
      }
      if (url.pathname === '/dev/maintain' && request.method === 'POST') {
        await authenticate(request, env)
        await scheduledBilling(env)
        await maintain(env)
        return reply({ swept: true })
      }
      if (url.pathname.startsWith('/dev/')) throw new Fault('not_found', 404)
      if (
        url.pathname === '/v1/billing/paddle/webhook' &&
        request.method === 'POST'
      )
        return new BillingService(env).receive(request)
      if (url.pathname.startsWith('/v1/billing/'))
        return billingRoute(request, env)
      return api(request, env)
    })
  },
}
