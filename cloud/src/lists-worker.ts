import { achievementList, isAchievementRoute } from './achievements.ts'
import type { ListEnv } from './achievements.ts'
import { requireValue, safe } from './http.ts'
import { listGate, tidy } from './lists-gate.ts'

// The lists-only server: GET /v1/achievements/schema/:appid and nothing else. No accounts, payments, saves or
// storage bucket. It is made to stay inside Cloudflare's free plan (100,000 requests and 100,000 written
// database rows a day for the whole Cloudflare account):
//  - a saved list is answered without writing anything to the database;
//  - only asking Steam for a list writes, at most 6 rows, and that happens at most ASKED_A_DAY times;
//  - past any limit, saved lists keep answering and the rest get a calm "later" (429 or 503 with Retry-After).
// The limits are in lists-gate.ts: Cloudflare starts an entry file only when it exports nothing but its handlers.

export default {
  async fetch(request: Request, env: ListEnv): Promise<Response> {
    const response = await safe(async () => {
      // For the app only: no web page may read it from a visitor's browser.
      requireValue(!request.headers.has('origin'), 'browser_origin_denied', 403)
      const { pathname } = new URL(request.url)
      requireValue(
        request.method === 'GET' && isAchievementRoute(pathname),
        'not_found',
        404,
      )
      return achievementList(request, env, fetch, console.warn, listGate(env))
    })
    // Without this the app would ask twice more within seconds.
    if (response.status === 503) response.headers.set('retry-after', '300')
    return response
  },
  async scheduled(_event: ScheduledController, env: ListEnv): Promise<void> {
    await tidy(env)
  },
}
