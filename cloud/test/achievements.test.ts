import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { after, before, beforeEach, test } from 'node:test'
import { getPlatformProxy } from 'wrangler'
import {
  achievementList,
  ANSWERS,
  ASKED,
  ASKED_BY_ALL,
  KEEP,
  STALE,
} from '../src/achievements.ts'
import { hash, safe } from '../src/http.ts'
import { maintain } from '../src/maintenance.ts'
import type { Env } from '../src/types.ts'
import production from '../src/worker.ts'

const KEY = 'fixture-steam-key-not-real'
let env: Env
let dispose: () => Promise<void>
let asked: Request[]
let logged: Record<string, string | number>[]
let steam: (request: Request) => Response | Promise<Response>

const SCHEMA = {
  game: {
    gameName: 'Fixture',
    availableGameStats: {
      stats: [{ name: 'private_stat', displayName: 'Not ours to pass on' }],
      achievements: [
        {
          name: 'FIRST',
          defaultvalue: 0,
          displayName: 'First',
          hidden: 0,
          description: 'Win once',
          icon: 'http://media.steampowered.com/steamcommunity/a.jpg',
          icongray: 'https://shared.akamai.steamstatic.com/b.jpg',
        },
        {
          name: 'SECRET',
          displayName: 'Secret',
          hidden: 1,
          icon: 'https://evil.example/steamstatic.com/a.jpg',
          icongray: 'https://steamstatic.com.evil.example/b.jpg',
        },
      ],
    },
  },
}
const PERCENT = {
  achievementpercentages: {
    achievements: [
      { name: 'FIRST', percent: '49.4' },
      { name: 'SECRET', percent: 2.5 },
    ],
  },
}
const working = (request: Request) =>
  Response.json(request.url.includes('GetSchemaForGame') ? SCHEMA : PERCENT)

function get(path: string, ip = '203.0.113.1') {
  return safe(() =>
    achievementList(
      new Request(`https://cloud.example/v1/achievements/schema/${path}`, {
        headers: { 'cf-connecting-ip': ip },
      }),
      env,
      async (input) => {
        const request = new Request(input)
        asked.push(request)
        return steam(request)
      },
      (entry) => logged.push(entry),
    ),
  )
}
async function body(response: Response) {
  return (await response.json()) as Record<string, unknown> & {
    achievements: Record<string, unknown>[]
  }
}
const limit = async (key: string, attempts: number) =>
  env.DB.prepare(
    'INSERT OR REPLACE INTO identity_limits(key_hash,window_start,attempts) VALUES(?,?,?)',
  )
    .bind(await hash(key), Math.floor(Date.now() / 900_000) * 900_000, attempts)
    .run()

before(async () => {
  const proxy = await getPlatformProxy<Env>({
    configPath: 'wrangler.dev.jsonc',
    persist: false,
    remoteBindings: false,
  })
  env = proxy.env
  dispose = proxy.dispose
  const folder = new URL('../migrations/', import.meta.url)
  for (const name of (await readdir(folder)).sort()) {
    const sql = await readFile(new URL(name, folder), 'utf8')
    await env.DB.exec(sql.replace(/^--.*$/gm, '').replace(/\r?\n/g, ' '))
  }
})
after(async () => {
  await dispose?.()
})
beforeEach(async () => {
  asked = []
  logged = []
  steam = working
  env.STEAM_WEB_API_KEY = KEY
  await env.DB.exec('DELETE FROM achievement_lists')
  await env.DB.exec('DELETE FROM identity_limits')
})

test('returns only public fields, without an account, and never the key', async () => {
  const response = await get('883710')
  assert.equal(response.status, 200)
  const raw = await response.clone().text()
  assert.ok(!raw.includes(KEY) && !raw.includes('private_stat'))
  const list = await body(response)
  assert.deepEqual(Object.keys(list).sort(), [
    'achievements',
    'app_id',
    'fetched_at',
    'language',
  ])
  assert.deepEqual(list.achievements, [
    {
      id: 'FIRST',
      name: 'First',
      description: 'Win once',
      hidden: false,
      icon: 'https://media.steampowered.com/steamcommunity/a.jpg',
      icon_locked: 'https://shared.akamai.steamstatic.com/b.jpg',
      percent: 49.4,
    },
    {
      id: 'SECRET',
      name: 'Secret',
      description: null,
      hidden: true,
      icon: null,
      icon_locked: null,
      percent: 2.5,
    },
  ])
  // The key goes in a header to the list request only, and never into an address.
  assert.equal(asked.length, 2)
  assert.equal(asked[0].headers.get('x-webapi-key'), KEY)
  assert.equal(asked[1].headers.get('x-webapi-key'), null)
  for (const request of asked) {
    assert.equal(new URL(request.url).origin, 'https://api.steampowered.com')
    assert.ok(!request.url.includes(KEY))
  }
})

test('keeps a list for 7 days per app and language', async () => {
  await get('883710')
  await get('883710', '203.0.113.2')
  assert.equal(asked.length, 2)
  await get('883710?l=french')
  assert.equal(asked.length, 4)
  const row = await env.DB.prepare(
    "SELECT expires_at-fetched_at AS kept FROM achievement_lists WHERE language='english'",
  ).first<{ kept: number }>()
  assert.equal(row?.kept, KEEP)
  await env.DB.exec(
    'UPDATE achievement_lists SET fetched_at=1,expires_at=unixepoch()*1000-1000',
  )
  await get('883710')
  assert.equal(asked.length, 6)
})

test('an expired list still answers while Steam does not, then goes', async () => {
  await get('883710')
  await env.DB.exec(
    'UPDATE achievement_lists SET fetched_at=1,expires_at=unixepoch()*1000-1000',
  )
  steam = () => new Response('down', { status: 503 })
  assert.equal((await body(await get('883710'))).achievements.length, 2)
  await maintain(env)
  const count = () =>
    env.DB.prepare('SELECT count(*) AS n FROM achievement_lists').first<{
      n: number
    }>()
  assert.equal((await count())?.n, 1)
  await env.DB.prepare('UPDATE achievement_lists SET expires_at=?')
    .bind(Date.now() - STALE - 1000)
    .run()
  assert.equal((await get('883710')).status, 503)
  await maintain(env)
  assert.equal((await count())?.n, 0)
})

test('a game without a list is remembered too', async () => {
  for (const answer of [
    () => new Response('', { status: 400 }),
    () => Response.json({ game: {} }),
  ]) {
    await env.DB.exec('DELETE FROM achievement_lists')
    asked = []
    steam = answer
    assert.deepEqual((await body(await get('480'))).achievements, [])
    assert.deepEqual((await body(await get('480'))).achievements, [])
    assert.equal(asked.length, 1)
  }
})

test('a list whose percentages failed is shown, and asked for again sooner', async () => {
  steam = (request) =>
    request.url.includes('GetSchemaForGame')
      ? working(request)
      : new Response('', { status: 403 })
  const list = await body(await get('883710'))
  assert.equal(list.achievements[0].percent, null)
  const row = await env.DB.prepare(
    'SELECT expires_at-fetched_at AS kept FROM achievement_lists',
  ).first<{ kept: number }>()
  assert.ok(row && row.kept < KEEP)
})

test('refuses made-up numbers and languages before asking Steam', async () => {
  for (const path of [
    '0',
    '-1',
    '1.5',
    '1e3',
    '007',
    'abc',
    '4294967296',
    '99999999999',
    '440?l=klingon',
    '440?l=english%26key=x',
  ])
    assert.equal((await get(path)).status, 400, path)
  assert.equal(asked.length, 0)
})

test('without the secret it says so and asks nobody', async () => {
  delete env.STEAM_WEB_API_KEY
  const response = await get('440')
  assert.equal(response.status, 503)
  assert.deepEqual(await response.json(), { error: 'achievements_unavailable' })
  assert.equal(asked.length, 0)
})

test('a refused key and a broken answer log fixed words only', async () => {
  steam = () => new Response(`Bad key ${KEY}`, { status: 403 })
  const refused = await get('440')
  assert.equal(refused.status, 503)
  assert.ok(!(await refused.text()).includes(KEY))
  steam = () => {
    throw new Error(`could not reach https://example/?key=${KEY}`)
  }
  assert.equal((await get('440')).status, 503)
  steam = () => new Response('<html>')
  assert.equal((await get('440')).status, 503)
  assert.deepEqual(logged, [
    { event: 'achievement_list_failed', step: 'schema', status: 403 },
    { event: 'achievement_list_failed', step: 'schema', status: 0 },
    { event: 'achievement_list_failed', step: 'schema', status: 200 },
  ])
})

test('limits one address, and everyone together', async () => {
  const ip = '203.0.113.9'
  await get('440', ip)
  await limit(`lists-asked:${ip}`, ASKED)
  const refused = await get('570', ip)
  assert.equal(refused.status, 429)
  const wait = Number(refused.headers.get('retry-after'))
  assert.ok(wait >= 60 && wait <= 900)
  assert.deepEqual(await refused.json(), { error: 'achievements_rate_limited' })
  // Lists already kept still answer, and another address is not affected.
  assert.equal((await get('440', ip)).status, 200)
  assert.equal((await get('570', '203.0.113.10')).status, 200)
  await limit(`lists:${ip}`, ANSWERS)
  assert.equal((await get('440', ip)).status, 429)
  await limit('lists-asked-by-all', ASKED_BY_ALL)
  assert.equal((await get('730', '203.0.113.11')).status, 429)
  // Under Steam's 100,000 calls a day even if every window is full.
  assert.ok(ASKED_BY_ALL * 96 < 100_000)
})

test('a list too big to keep is still answered', async () => {
  const many = Array.from({ length: 3000 }, (_, at) => ({
    name: `A${at}`,
    displayName: `Name ${at}`,
    description: 'ж'.repeat(400),
    hidden: 0,
  }))
  steam = (request) =>
    request.url.includes('GetSchemaForGame')
      ? Response.json({ game: { availableGameStats: { achievements: many } } })
      : Response.json(PERCENT)
  assert.equal((await body(await get('440'))).achievements.length, 3000)
  const row = await env.DB.prepare(
    'SELECT count(*) AS n FROM achievement_lists',
  ).first<{ n: number }>()
  assert.equal(row?.n, 0)
})

test('the deployed Worker answers it without sign-in, for GET and apps only', async () => {
  await get('440')
  const call = (init?: RequestInit) =>
    production.fetch(
      new Request('https://cloud.example/v1/achievements/schema/440', init),
      env,
    )
  assert.equal((await call()).status, 200)
  assert.notEqual((await call({ method: 'POST' })).status, 200)
  assert.equal(
    (await call({ headers: { origin: 'https://page.example' } })).status,
    403,
  )
})
