import { api } from './api.ts'
import { applyEntitlement, login, productionBilling } from './auth.ts'
import { reply, requireValue, safe } from './http.ts'
import { maintain } from './maintenance.ts'
import type { Env } from './types.ts'
import {
  BillingService,
  billingRoute,
  scheduledBilling,
} from './billing/service.ts'
import { checkoutPage } from './billing/checkout-page.ts'
import { authConfig, productionIdentity } from './identity/supabase.ts'

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const path = new URL(request.url).pathname
    return safe(async () => {
      if (path === '/checkout' && request.method === 'GET')
        return checkoutPage(env)
      // Desktop-only API: no ambient cookies and no browser cross-origin grants.
      requireValue(!request.headers.has('origin'), 'browser_origin_denied', 403)
      if (path === '/v1/auth/config' && request.method === 'GET')
        return reply(authConfig(env))
      if (path === '/v1/billing/paddle/webhook' && request.method === 'POST')
        return new BillingService(env).receive(request)
      if (path === '/v1/login' && request.method === 'POST')
        return login(request, env, productionIdentity(env))
      if (path === '/v1/billing/event' && request.method === 'POST') {
        await applyEntitlement(env, await productionBilling.verify(request))
        return reply({ accepted: true })
      }
      authConfig(env)
      if (path.startsWith('/v1/billing/')) return billingRoute(request, env)
      return api(request, env)
    }, path)
  },
  async scheduled(_event: ScheduledController, env: Env): Promise<void> {
    await scheduledBilling(env)
    await maintain(env)
  },
}
