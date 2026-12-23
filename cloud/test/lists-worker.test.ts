import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFile, readdir } from 'node:fs/promises'
import { after, before, beforeEach, test } from 'node:test'
import { getPlatformProxy } from 'wrangler'
import { achievementList, STALE } from '../src/achievements.ts'
import type { ListEnv } from '../src/achievements.ts'
import { safe } from '../src/http.ts'
import {
  ANSWERS_A_MINUTE,
  ASKED_A_DAY,
  ASKED_AN_HOUR,
  ASKED_BY_ALL_AN_HOUR,
  FAIR_SHARE,
  listGate,
  network,
  tidy,
} from '../src/lists-gate.ts'
import * as entry from '../src/lists-worker.ts'

const worker = entry.default
const KEY = 'fixture-steam-key-not-real'
const HOUR = 3_600_000
let real: D1Database
let env: ListEnv
let dispose: () => Promise<void>
let steamAsked = 0
let written = 0
let broken: 'no' | 'writes' | 'all' = 'no'
// Every test gets minutes of its own, so the counts kept in memory start empty.
let now = Math.floor(Date.now() / HOUR) * HOUR

type Statement = { sql: string; real: D1PreparedStatement }
/** The real local database, with its written rows counted and the free plan's daily refusal imitated. */
function counted(db: D1Database): D1Database {
  const refuse = (sql: string) => {
    if (broken === 'all' || (broken === 'writes' && !/^\s*SELECT/i.test(sql)))
      throw new Error('D1_ERROR: daily limit reached')
  }
  const note = <T>(result: D1Result<T>) => {
    written += result.meta.rows_written ?? 0
    return result
  }
  const wrap = (sql: string, statement: D1PreparedStatement) => {
    const all = async () => {
      refuse(sql)
      return note(await statement.all())
    }
    return {
      sql,
      real: statement,
      bind: (...values: unknown[]) => wrap(sql, statement.bind(...values)),
      all,
      run: all,
      first: async () => (await all()).results[0] ?? null,
    }
  }
  return {
    prepare: (sql: string) => wrap(sql, db.prepare(sql)),
    batch: async (list: unknown[]) => {
      const statements = list as Statement[]
      for (const { sql } of statements) refuse(sql)
      return (await db.batch(statements.map((x) => x.real))).map(note)
    },
  } as unknown as D1Database
}

const steam = async (input: RequestInfo | URL) => {
  steamAsked += 1
  return Response.json(
    new Request(input).url.includes('GetSchemaForGame')
      ? {
          game: {
            availableGameStats: {
              achievements: [{ name: 'FIRST', displayName: 'First' }],
            },
          },
        }
      : {
          achievementpercentages: {
            achievements: [{ name: 'FIRST', percent: '49.4' }],
          },
        },
  )
}
const get = (app: number, ip = '203.0.113.1') =>
  safe(() =>
    achievementList(
      new Request(`https://lists.example/v1/achievements/schema/${app}`, {
        headers: { 'cf-connecting-ip': ip },
      }),
      env,
      steam,
      () => {},
      listGate(env, () => now),
    ),
  )
const used = (id: 'hour' | 'day', asked: number) =>
  real
    .prepare('INSERT OR REPLACE INTO list_counts(id,slot,asked) VALUES(?,?,?)')
    .bind(id, Math.floor(now / (id === 'hour' ? HOUR : 24 * HOUR)), asked)
    .run()

before(async () => {
  const proxy = await getPlatformProxy<ListEnv>({
    configPath: 'wrangler.dev.jsonc',
    persist: false,
    remoteBindings: false,
  })
  real = proxy.env.DB
  dispose = proxy.dispose
  const folder = new URL('../migrations-lists/', import.meta.url)
  for (const name of (await readdir(folder)).sort()) {
    const sql = await readFile(new URL(name, folder), 'utf8')
    await real.exec(sql.replace(/^--.*$/gm, '').replace(/\r?\n/g, ' '))
  }
  env = { DB: counted(real), STEAM_WEB_API_KEY: KEY }
})
after(async () => {
  await dispose?.()
})
beforeEach(async () => {
  await real.exec('DELETE FROM achievement_lists')
  await real.exec('DELETE FROM list_counts')
  now += 60_000
  broken = 'no'
  steamAsked = written = 0
})

test('a saved list writes nothing, and a new one stays inside the free daily writes', async () => {
  assert.equal((await get(440)).status, 200)
  const first = written
  assert.ok(first > 0 && first <= 4, `${first} rows`)
  assert.equal(steamAsked, 2)
  written = 0
  const again = await get(440, '203.0.113.2')
  assert.equal(again.headers.get('content-type'), 'application/json')
  assert.equal(again.headers.get('cache-control'), 'no-store')
  const list = (await again.json()) as { app_id: number; achievements: [] }
  assert.equal(list.app_id, 440)
  assert.equal(list.achievements.length, 1)
  assert.deepEqual([written, steamAsked], [0, 2])
  // Clearing up later deletes the caller's count and the list: two more rows.
  assert.ok((first + 2) * ASKED_A_DAY <= 50_000)
})

test('one network is stopped, its saved lists and other people are not', async () => {
  for (let app = 1; app <= ASKED_AN_HOUR; app += 1)
    assert.equal((await get(app)).status, 200)
  written = 0
  const refused = await get(9_999)
  assert.equal(refused.status, 429)
  const wait = Number(refused.headers.get('retry-after'))
  assert.ok(wait >= 60 && wait <= 3_600)
  // A refusal is free too: asking on and on can't use up the day's writes.
  assert.equal(written, 0)
  assert.equal((await get(1)).status, 200)
  assert.equal((await get(9_999, '203.0.113.2')).status, 200)
  now += HOUR
  assert.equal((await get(9_998)).status, 200)
})

test('a few networks can not take the whole hour or day', async () => {
  for (const [id, most] of [
    ['hour', ASKED_BY_ALL_AN_HOUR],
    ['day', ASKED_A_DAY],
  ] as const) {
    await real.exec('DELETE FROM list_counts')
    now += HOUR
    await used(id, most / 2)
    const first = id === 'hour' ? 1_000 : 2_000
    for (let at = 0; at < FAIR_SHARE; at += 1)
      assert.equal((await get(first + at)).status, 200)
    assert.equal((await get(first + 500)).status, 429)
    assert.equal((await get(first + 501, '203.0.113.2')).status, 200)
    await used(id, most)
    assert.equal((await get(first + 502, '203.0.113.3')).status, 429)
    assert.equal((await get(first, '203.0.113.3')).status, 200)
  }
})

test('many asks at the same moment stay near the limit', async () => {
  await used('hour', ASKED_BY_ALL_AN_HOUR - 3)
  const all = await Promise.all(
    Array.from({ length: 12 }, (_, at) => get(100 + at, `198.51.100.${at}`)),
  )
  assert.equal(all.filter((x) => x.status === 200).length, 3)
  assert.equal(all.filter((x) => x.status === 429).length, 9)
})

test('when the day’s writes are used up, saved lists go on, even expired ones', async () => {
  await get(440)
  await real.exec(
    'UPDATE achievement_lists SET fetched_at=1,expires_at=unixepoch()*1000-1000',
  )
  broken = 'writes'
  assert.equal((await get(440)).status, 200)
  const other = await get(570)
  assert.equal(other.status, 429)
  assert.deepEqual(await other.json(), { error: 'achievements_rate_limited' })
  assert.equal(steamAsked, 2)
})

test('a database that answers nothing gives a calm "later" without details', async () => {
  broken = 'all'
  const response = await worker.fetch(
    new Request('https://lists.example/v1/achievements/schema/440'),
    env,
  )
  assert.equal(response.status, 503)
  assert.equal(response.headers.get('retry-after'), '300')
  assert.deepEqual(await response.json(), { error: 'service_unavailable' })
})

test('a flood from one network is stopped before the database', async () => {
  await get(440)
  let refused = 0
  for (let at = 0; at < ANSWERS_A_MINUTE + 10; at += 1)
    if ((await get(440)).status === 429) refused += 1
  assert.equal(refused, 11)
  assert.equal((await get(440, '203.0.113.2')).status, 200)
})

test('a home’s IPv6 addresses are one network', () => {
  assert.equal(network('203.0.113.7'), '203.0.113.7')
  assert.equal(network('2001:db8:1:ab12::1'), network('2001:DB8:1:abff:9::2'))
  assert.notEqual(network('2001:db8:1:ab12::1'), network('2001:db8:1:ac12::1'))
  assert.equal(network('2001:db8::1'), network('2001:db8:0:0:5:6:7:8'))
  assert.equal(network('::1'), '0:0:0:0::/56')
})

test('no address is stored, and the hashes go within hours', async () => {
  await get(440, '203.0.113.77')
  const rows = () =>
    real.prepare("SELECT id FROM list_counts WHERE id LIKE 'from:%'").all<{
      id: string
    }>()
  const [first] = (await rows()).results
  assert.match(first.id, /^from:[0-9a-f]{32}$/)
  now += HOUR
  await get(441, '203.0.113.77')
  assert.equal(new Set((await rows()).results.map((x) => x.id)).size, 2)
  await tidy(env, now + 2 * HOUR)
  assert.equal((await rows()).results.length, 0)
})

test('old lists go, and the oldest first when the database fills', async () => {
  const put = (app: number, size: number, at: number) =>
    real
      .prepare(
        'INSERT INTO achievement_lists(app_id,language,body,fetched_at,expires_at) VALUES(?,?,?,?,?)',
      )
      .bind(app, 'english', 'x'.repeat(size), at, at + HOUR)
      .run()
  const time = Date.now()
  await put(1, 10, time - STALE - 2 * HOUR)
  await put(2, 10, time)
  await tidy(env, time)
  const left = await real
    .prepare('SELECT app_id,size FROM achievement_lists')
    .all()
  assert.deepEqual(left.results, [{ app_id: 2, size: 10 }])
})

test('the entry file exports only its handlers, or Cloudflare would not start it', () => {
  assert.deepEqual(Object.keys(entry), ['default'])
})

test('it answers lists for the app, and nothing else', async () => {
  const call = async (path: string, init?: RequestInit) =>
    (await worker.fetch(new Request(`https://lists.example${path}`, init), env))
      .status
  await get(440)
  const list = '/v1/achievements/schema/440'
  assert.equal(await call(list), 200)
  assert.equal(await call(list, { method: 'POST' }), 404)
  assert.equal(
    await call(list, { headers: { origin: 'https://page.example' } }),
    403,
  )
  for (const path of [
    '/',
    '/v1/login',
    '/v1/auth/config',
    '/v1/billing/checkout',
    '/v1/billing/paddle/webhook',
    '/checkout',
    '/v1/account',
  ])
    assert.equal(await call(path), 404, path)
})

test('the deployed bundle holds no accounts or payments, and its settings are free ones', async () => {
  const out = '.wrangler/test-lists'
  const built = spawnSync(
    `npx wrangler deploy --dry-run --config wrangler.lists.example.jsonc --outdir ${out}`,
    { shell: true, encoding: 'utf8' },
  )
  assert.equal(built.status, 0, built.stderr)
  const code = await readFile(`${out}/lists-worker.js`, 'utf8')
  for (const word of ['supabase', 'paddle', 'wrapped_key', 'OBJECTS'])
    assert.ok(!code.toLowerCase().includes(word.toLowerCase()), word)
  const text = await readFile('wrangler.lists.example.jsonc', 'utf8')
  const settings = JSON.parse(
    text.replace(/^\s*\/\/.*$/gm, '').replace(/,(\s*[}\]])/g, '$1'),
  )
  assert.deepEqual(Object.keys(settings).sort(), [
    '$schema',
    'compatibility_date',
    'd1_databases',
    'main',
    'name',
    'observability',
    'preview_urls',
    'send_metrics',
    'triggers',
    'workers_dev',
  ])
})
