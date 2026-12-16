import { achievementList, isAchievementRoute } from './achievements.ts'
import { api } from './api.ts'
import { applyEntitlement, login, productionBilling } from './auth.ts'
import { reply, requireValue, safe } from './http.ts'
import type { Env } from './types.ts'
import { BillingService, billingRoute } from './billing/service.ts'
import { scheduledJobs } from './scheduled.ts'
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
      // Public: no account, so it comes before anything that asks who is calling.
      if (isAchievementRoute(path) && request.method === 'GET')
        return achievementList(request, env)
      authConfig(env)
      if (path.startsWith('/v1/billing/')) return billingRoute(request, env)
      return api(request, env)
    }, path)
  },
  async scheduled(_event: ScheduledController, env: Env): Promise<void> {
    await scheduledJobs(env)
  },
}
