import { forgetOldLists } from './achievements.ts'
import type { ListEnv, ListGate } from './achievements.ts'
import { Fault } from './http.ts'

// The limits of the lists-only server (lists-worker.ts), made for Cloudflare's free plan.

const HOUR = 3_600_000
const DAY = 24 * HOUR
/** Answers for one network in a minute, counted in memory only. */
export const ANSWERS_A_MINUTE = 120
/** Lists asked from Steam for one network in an hour. */
export const ASKED_AN_HOUR = 40
/** Lists asked from Steam for everyone. */
export const ASKED_BY_ALL_AN_HOUR = 1_000
export const ASKED_A_DAY = 8_000
/** Once half of the hour or the day is used, a network gets only this many an hour: a few can't take it all. */
export const FAIR_SHARE = 5
/** The free database holds 500 MB. Past this many characters of lists, the oldest go. */
const MAX_KEPT = 200_000_000

const limited = () => new Fault('achievements_rate_limited', 429)

/** One home is one network: an IPv4 address, or the /56 an IPv6 connection usually gets. */
export function network(ip: string): string {
  if (!ip.includes(':')) return ip
  const [head = '', tail] = ip.toLowerCase().split('::')
  const left = head ? head.split(':') : []
  const right = tail ? tail.split(':') : []
  const gap =
    tail === undefined ? 0 : Math.max(8 - left.length - right.length, 0)
  const groups = [...left, ...Array<string>(gap).fill('0'), ...right]
    .slice(0, 4)
    .map((group) => parseInt(group, 16) || 0)
  groups[3] = (groups[3] ?? 0) & 0xff00
  return groups.map((group) => group.toString(16)).join(':') + '::/56'
}

/** Can't be turned back into an address without the server's secret, and is different every hour. */
async function mark(secret: string, value: string): Promise<string> {
  const text = new TextEncoder()
  const key = await crypto.subtle.importKey(
    'raw',
    text.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const signed = await crypto.subtle.sign('HMAC', key, text.encode(value))
  return [...new Uint8Array(signed).slice(0, 16)]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
}

// Memory of this one running copy of the Worker: a first brake that costs nothing.
let minute = 0
const answers = new Map<string, number>()

export function listGate(env: ListEnv, clock = Date.now): ListGate {
  return {
    async answer(caller) {
      const now = Math.floor(clock() / 60_000)
      if (now !== minute || answers.size > 20_000) answers.clear()
      minute = now
      const from = network(caller)
      const count = (answers.get(from) ?? 0) + 1
      answers.set(from, count)
      if (count > ANSWERS_A_MINUTE) throw limited()
    },
    async ask(caller) {
      const hour = Math.floor(clock() / HOUR)
      const day = Math.floor(clock() / DAY)
      const from = await mark(
        env.STEAM_WEB_API_KEY ?? '',
        `${network(caller)} ${hour}`,
      )
      const slots: [string, number][] = [
        [`from:${from}`, hour],
        ['hour', hour],
        ['day', day],
      ]
      try {
        // Reading first: an ask that is refused writes nothing, so it can't use up the day's writes.
        const { results } = await env.DB.prepare(
          'SELECT id,slot,asked FROM list_counts WHERE id IN (?,?,?)',
        )
          .bind(...slots.map(([id]) => id))
          .all<{ id: string; slot: number; asked: number }>()
        const [mine, all, today] = slots.map(
          ([id, slot]) =>
            results.find((row) => row.id === id && row.slot === slot)?.asked ??
            0,
        )
        const halfUsed =
          all >= ASKED_BY_ALL_AN_HOUR / 2 || today >= ASKED_A_DAY / 2
        if (
          mine >= (halfUsed ? FAIR_SHARE : ASKED_AN_HOUR) ||
          all >= ASKED_BY_ALL_AN_HOUR ||
          today >= ASKED_A_DAY
        )
          throw limited()
        const counted = await env.DB.batch<{ asked: number }>(
          slots.map(([id, slot]) =>
            env.DB.prepare(
              'INSERT INTO list_counts(id,slot,asked) VALUES(?,?,1) ON CONFLICT(id) DO UPDATE SET asked=CASE WHEN slot=excluded.slot THEN asked+1 ELSE 1 END,slot=excluded.slot RETURNING asked',
            ).bind(id, slot),
          ),
        )
        // Again on what was really counted, for many asks at the same moment.
        const most = [ASKED_AN_HOUR, ASKED_BY_ALL_AN_HOUR, ASKED_A_DAY]
        if (
          counted.some(({ results: [row] }, at) => !row || row.asked > most[at])
        )
          throw limited()
      } catch {
        // Also when the database takes no more today: what can't be counted isn't asked.
        throw limited()
      }
    },
    // The next hour. A used-up day is refused again then, which costs nothing.
    wait: () => Math.max(3_600 - (Math.floor(clock() / 1000) % 3_600), 60),
  }
}

export async function tidy(env: ListEnv, now = Date.now()): Promise<void> {
  await env.DB.prepare(
    "DELETE FROM list_counts WHERE id LIKE 'from:%' AND slot<?",
  )
    .bind(Math.floor(now / HOUR) - 1)
    .run()
  await forgetOldLists(env, now)
  const kept = await env.DB.prepare(
    'SELECT sum(size) AS size FROM achievement_lists',
  ).first<{ size: number | null }>()
  if ((kept?.size ?? 0) > MAX_KEPT)
    await env.DB.prepare(
      'DELETE FROM achievement_lists WHERE (app_id,language) IN (SELECT app_id,language FROM achievement_lists ORDER BY fetched_at LIMIT 500)',
    ).run()
}
