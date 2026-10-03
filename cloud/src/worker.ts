import { api } from './api.ts'
import {
  applyEntitlement,
  login,
  productionBilling,
  productionIdentity,
} from './auth.ts'
import { reply, requireValue, safe } from './http.ts'
import { maintain } from './maintenance.ts'
import type { Env } from './types.ts'

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    return safe(async () => {
      // Desktop-only API: no ambient cookies and no browser cross-origin grants.
      requireValue(!request.headers.has('origin'), 'browser_origin_denied', 403)
      const path = new URL(request.url).pathname
      if (path === '/v1/login' && request.method === 'POST')
        return login(request, env, productionIdentity)
      if (path === '/v1/billing/event' && request.method === 'POST') {
        await applyEntitlement(env, await productionBilling.verify(request))
        return reply({ accepted: true })
      }
      return api(request, env)
    })
  },
  async scheduled(_event: ScheduledController, env: Env): Promise<void> {
    await maintain(env)
  },
}
