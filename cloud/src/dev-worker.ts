// Separate local entrypoint, never imported by worker.ts or the production bundle.
import { api } from './api.ts'
import { applyEntitlement, authenticate, login } from './auth.ts'
import { Fault, integer, json, reply, requireValue, safe } from './http.ts'
import { maintain } from './maintenance.ts'
import type { Account, Env, IdentityProvider } from './types.ts'

const identity: IdentityProvider = {
  async verify(proof) {
    requireValue(
      ['fixture-alice', 'fixture-bob'].includes(proof),
      'unknown_fixture',
      401,
    )
    return `development:${proof}`
  },
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    return safe(async () => {
      const url = new URL(request.url)
      requireValue(
        ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) &&
          !request.headers.has('origin'),
        'local_development_only',
        403,
      )
      if (url.pathname === '/dev/login' && request.method === 'POST')
        return login(request, env, identity)
      if (url.pathname === '/dev/entitlement' && request.method === 'POST') {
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
        })
        return reply({ accepted: true })
      }
      if (url.pathname === '/dev/maintain' && request.method === 'POST') {
        await authenticate(request, env)
        await maintain(env)
        return reply({ swept: true })
      }
      if (url.pathname.startsWith('/dev/')) throw new Fault('not_found', 404)
      return api(request, env)
    })
  },
}
