import type { Fetcher } from './billing/paddle.ts'
import { Fault, reply, requireValue } from './http.ts'
import { limitIdentity } from './limits.ts'
import type { Env } from './types.ts'

// GET /v1/achievements/schema/:appid, optionally ?l=<a Steam language>.
// Steam's public achievement list for one game, read with the server's own key (the STEAM_WEB_API_KEY
// secret) and kept for 7 days. No account: nothing about the caller is read, stored or sent to Steam.

const SCHEMA =
  'https://api.steampowered.com/ISteamUserStats/GetSchemaForGame/v2/'
const PERCENT =
  'https://api.steampowered.com/ISteamUserStats/GetGlobalAchievementPercentagesForApp/v2/'
const ROUTE = /^\/v1\/achievements\/schema\/([^/]+)$/
const DAY = 86_400_000
export const KEEP = 7 * DAY
// "No list" and a list without its percentages are asked for again sooner.
const KEEP_INCOMPLETE = DAY
// An expired list still answers while Steam does not, for at most this long.
export const STALE = 30 * DAY
// Per address and 15 minutes: all answers, and the ones that have to ask Steam.
export const ANSWERS = 240
export const ASKED = 60
// Everyone together, per 15 minutes: at most 86,400 keyed calls a day, under Steam's 100,000.
export const ASKED_BY_ALL = 900
const MAX_ROWS = 10_000
const MAX_BODY = 1_500_000
const MAX_ANSWER = 8_000_000

// Steam's own language names (the only values sent on, so the cache cannot be filled with invented ones).
const LANGUAGES = new Set(
  (
    'arabic bulgarian schinese tchinese czech danish dutch english finnish french german greek hungarian ' +
    'indonesian italian japanese koreana norwegian polish portuguese brazilian romanian russian spanish ' +
    'latam swedish thai turkish ukrainian vietnamese'
  ).split(' '),
)

export interface PublicAchievement {
  id: string
  name: string
  description: string | null
  hidden: boolean
  icon: string | null
  icon_locked: string | null
  percent: number | null
}
export interface PublicList {
  app_id: number
  language: string
  achievements: PublicAchievement[]
  fetched_at: number
}
type Log = (entry: Record<string, string | number>) => void
export type ListEnv = Pick<Env, 'DB' | 'STEAM_WEB_API_KEY'>
/** How much may be asked. Both refuse with a 429 Fault; `caller` is the address the request came from. */
export interface ListGate {
  /** Before any answer. */
  answer(caller: string): Promise<void>
  /** Before Steam is asked. */
  ask(caller: string): Promise<void>
  /** Seconds until asking again makes sense. */
  wait(): number
}

/** The full Cloud's limits, counted in its database per 15 minutes. */
function cloudGate(env: ListEnv): ListGate {
  const limited = 'achievements_rate_limited'
  return {
    answer: (caller) => limitIdentity(env, `lists:${caller}`, ANSWERS, limited),
    async ask(caller) {
      await limitIdentity(env, `lists-asked:${caller}`, ASKED, limited)
      await limitIdentity(env, 'lists-asked-by-all', ASKED_BY_ALL, limited)
    },
    wait: () => Math.max(900 - (Math.floor(Date.now() / 1000) % 900), 60),
  }
}

export function isAchievementRoute(path: string): boolean {
  return ROUTE.test(path)
}

// Fixed words and a status only: never the address asked, the answer, the key or who asked.
function steamFailed(step: 'schema' | 'percent', status: number, log: Log) {
  log({ event: 'achievement_list_failed', step, status })
}

async function ask(
  url: string,
  headers: Record<string, string>,
  step: 'schema' | 'percent',
  fetcher: Fetcher,
  log: Log,
): Promise<{ status: number; body: unknown }> {
  let status = 0
  try {
    const response = await fetcher(
      new Request(url, {
        headers: { accept: 'application/json', ...headers },
        redirect: 'manual',
        signal: AbortSignal.timeout(10_000),
      }),
    )
    status = response.status
    if (status !== 200) {
      await response.body?.cancel()
      // 400 and 404: Steam has nothing for this number. That is an answer, not a failure.
      if (status !== 400 && status !== 404) steamFailed(step, status, log)
      return { status, body: null }
    }
    const text = await response.text()
    if (text.length > MAX_ANSWER) throw new Error('too_large')
    return { status, body: JSON.parse(text) }
  } catch {
    // The reason is dropped on purpose: an error text can carry the address that was asked.
    steamFailed(step, status, log)
    return { status: 0, body: null }
  }
}

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
const rows = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])
const text = (value: unknown, max: number): string | null =>
  typeof value === 'string' && value.trim() && value.length <= max
    ? value
    : null

// Steam's picture hosts only, over https: the app fetches whatever is named here.
function icon(value: unknown): string | null {
  const link = text(value, 1024)
  if (!link) return null
  try {
    const url = new URL(link)
    if (url.protocol === 'http:') url.protocol = 'https:'
    return url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !url.port &&
      /(^|\.)(steamstatic\.com|steampowered\.com|steamcdn-a\.akamaihd\.net)$/.test(
        url.hostname,
      )
      ? url.href
      : null
  } catch {
    return null
  }
}

const listed = (schema: unknown): unknown[] =>
  rows(record(record(record(schema).game).availableGameStats).achievements)

export function publicRows(
  schema: unknown,
  percent: unknown,
): PublicAchievement[] {
  const shares = new Map<string, number>()
  for (const row of rows(
    record(record(percent).achievementpercentages).achievements,
  )) {
    const { name, percent: share } = record(row)
    // Steam writes the share as text ("49.4") or as a number.
    const value =
      typeof share === 'string' && share.trim() ? Number(share) : share
    if (
      typeof name === 'string' &&
      typeof value === 'number' &&
      value >= 0 &&
      value <= 100
    )
      shares.set(name, value)
  }
  const list = new Map<string, PublicAchievement>()
  for (const row of listed(schema).slice(0, MAX_ROWS)) {
    const item = record(row)
    const id = text(item.name, 512)
    if (!id || list.has(id)) continue
    const hidden = item.hidden === 1 || item.hidden === true
    list.set(id, {
      id,
      name: text(item.displayName, 512) ?? id,
      description: text(item.description, 4096),
      hidden,
      icon: icon(item.icon),
      icon_locked: icon(item.icongray),
      percent: shares.get(id) ?? null,
    })
  }
  return [...list.values()]
}

// A saved list is already the JSON to send: not reading it again keeps an answer cheap.
function saved(body: string): Response {
  const response = reply(null)
  return new Response(body, { headers: response.headers })
}

// "Busy" says how long to wait, so an app does not ask again before that.
export async function achievementList(
  request: Request,
  env: ListEnv,
  fetcher: Fetcher = fetch,
  log: Log = console.warn,
  gate: ListGate = cloudGate(env),
): Promise<Response> {
  try {
    return await answer(request, env, fetcher, log, gate)
  } catch (error) {
    if (!(error instanceof Fault) || error.status !== 429) throw error
    const response = reply({ error: error.code }, 429)
    response.headers.set('retry-after', String(gate.wait()))
    return response
  }
}

async function answer(
  request: Request,
  env: ListEnv,
  fetcher: Fetcher,
  log: Log,
  gate: ListGate,
): Promise<Response> {
  const url = new URL(request.url)
  const named = url.pathname.match(ROUTE)?.[1] ?? ''
  const app = /^[1-9]\d{0,9}$/.test(named) ? Number(named) : 0
  requireValue(app > 0 && app <= 4_294_967_295, 'invalid_app')
  const language = url.searchParams.get('l') ?? 'english'
  requireValue(LANGUAGES.has(language), 'invalid_language')
  const caller = request.headers.get('cf-connecting-ip') ?? 'local'
  await gate.answer(caller)

  const now = Date.now()
  const kept = await env.DB.prepare(
    'SELECT body,expires_at FROM achievement_lists WHERE app_id=? AND language=? AND expires_at>?',
  )
    .bind(app, language, now - STALE)
    .first<{ body: string; expires_at: number }>()
  if (kept && kept.expires_at > now) return saved(kept.body)
  const orKept = (fault: Fault): Response => {
    if (kept) return saved(kept.body)
    throw fault
  }

  const key = env.STEAM_WEB_API_KEY
  if (!key) return orKept(new Fault('achievements_unavailable', 503))
  try {
    await gate.ask(caller)
  } catch (error) {
    if (error instanceof Fault) return orKept(error)
    throw error
  }

  // The key travels in a header, never in the address.
  const schema = await ask(
    `${SCHEMA}?appid=${app}&l=${language}`,
    { 'x-webapi-key': key },
    'schema',
    fetcher,
    log,
  )
  const known = schema.status === 200
  if (!known && schema.status !== 400 && schema.status !== 404)
    return orKept(new Fault('achievements_unavailable', 503))
  let achievements: PublicAchievement[] = []
  let complete = false
  if (listed(schema.body).length) {
    // Public at Steam: no key is sent.
    const percent = await ask(
      `${PERCENT}?gameid=${app}`,
      {},
      'percent',
      fetcher,
      log,
    )
    achievements = publicRows(schema.body, percent.body)
    complete = percent.status === 200 && achievements.length > 0
  }
  const list: PublicList = {
    app_id: app,
    language,
    achievements,
    fetched_at: now,
  }
  const body = JSON.stringify(list)
  // A list too big for one row is still answered, only not kept.
  if (new TextEncoder().encode(body).length <= MAX_BODY) {
    try {
      await env.DB.prepare(
        'INSERT INTO achievement_lists(app_id,language,body,fetched_at,expires_at) VALUES(?,?,?,?,?) ON CONFLICT(app_id,language) DO UPDATE SET body=excluded.body,fetched_at=excluded.fetched_at,expires_at=excluded.expires_at',
      )
        .bind(
          app,
          language,
          body,
          now,
          now + (complete ? KEEP : KEEP_INCOMPLETE),
        )
        .run()
    } catch {
      // The database is full or takes no more today: this list is still answered.
      log({ event: 'achievement_list_not_saved' })
    }
  }
  return saved(body)
}

export async function forgetOldLists(env: ListEnv, now = Date.now()) {
  await env.DB.prepare('DELETE FROM achievement_lists WHERE expires_at<?')
    .bind(now - STALE)
    .run()
}
