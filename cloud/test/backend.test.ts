import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { after, before, test } from 'node:test'
import { getPlatformProxy } from 'wrangler'
import worker from '../src/dev-worker.ts'
import production from '../src/worker.ts'
import { hash } from '../src/http.ts'
import { maintain } from '../src/maintenance.ts'
import { grantSql } from '../scripts/grant-plan.ts'
import type { Env } from '../src/types.ts'

let env: Env
let dispose: () => Promise<void>
interface Session {
  token: string
  accountId: string
  deviceId: string
}
let alice: Session
let laptop: Session
let bob: Session
const profile = crypto.randomUUID()
let firstObject: string
let firstSnapshot: string
let committedBody: Record<string, unknown>

async function call(
  path: string,
  method = 'GET',
  body?: unknown,
  session?: Session,
  headers?: Record<string, string>,
) {
  return worker.fetch(
    new Request(`http://127.0.0.1${path}`, {
      method,
      headers: {
        ...(session ? { authorization: `Bearer ${session.token}` } : {}),
        ...headers,
      },
      ...(body === undefined
        ? {}
        : {
            body:
              body instanceof Uint8Array
                ? (body as Uint8Array<ArrayBuffer>)
                : JSON.stringify(body),
          }),
    }),
    env,
  )
}
async function result(
  response: Response,
  status = 200,
): Promise<Record<string, unknown>> {
  const body = (await response.json()) as Record<string, unknown>
  assert.equal(response.status, status, JSON.stringify(body))
  return body
}
async function signIn(proof: string, name: string): Promise<Session> {
  return (await result(
    await call('/dev/login', 'POST', {
      proof,
      deviceId: crypto.randomUUID(),
      deviceName: name,
      platform: 'test',
    }),
  )) as unknown as Session
}
async function entitlement(
  session: Session,
  version: number,
  periodEnd = Date.now() + 86_400_000,
  state = 'active',
  quota = 1024 * 1024,
) {
  return result(
    await call(
      '/dev/entitlement',
      'POST',
      { version, state, periodEnd, quota },
      session,
    ),
  )
}
function ciphertext(): Uint8Array<ArrayBuffer> {
  const value = crypto.getRandomValues(new Uint8Array(100))
  value.set([83, 72, 67, 49])
  return value
}
async function reserve(
  session: Session,
  payload: Uint8Array<ArrayBuffer>,
  objectId = crypto.randomUUID(),
) {
  await result(
    await call(
      '/v1/objects/reserve',
      'POST',
      { id: objectId, size: payload.length, digest: await hash(payload) },
      session,
    ),
  )
  return objectId
}
async function grant(session: Session, objectId: string, operation: string) {
  return (
    await result(
      await call('/v1/grants', 'POST', { objectId, operation }, session),
    )
  ).grant as string
}
async function upload(session: Session, payload = ciphertext()) {
  const objectId = await reserve(session, payload)
  const token = await grant(session, objectId, 'put')
  await result(
    await call(`/v1/objects/${objectId}`, 'PUT', payload, session, {
      'x-transfer-grant': token,
    }),
  )
  return { objectId, payload, token }
}
function snapshotBody(
  objectId: string,
  expected: string | null,
  parent = expected,
) {
  return {
    id: crypto.randomUUID(),
    profileId: profile,
    parentId: parent,
    expectedHead: expected,
    advance: true,
    preserved: false,
    manifestObject: objectId,
    contentId: '1'.repeat(64),
    capturedAt: 1000,
    objects: [objectId],
  }
}

before(async () => {
  const proxy = await getPlatformProxy<Env>({
    configPath: 'wrangler.dev.jsonc',
    persist: false,
    remoteBindings: false,
  })
  env = proxy.env
  dispose = proxy.dispose
  const sql = await readFile(
    new URL('../migrations/0001_cloud.sql', import.meta.url),
    'utf8',
  )
  // D1 exec accepts SQL statements on lines; keep trigger bodies on one line.
  await env.DB.exec(sql.replace(/^--.*$/gm, '').replace(/\r?\n/g, ' '))
  const billingSql = await readFile(
    new URL('../migrations/0002_paddle.sql', import.meta.url),
    'utf8',
  )
  await env.DB.exec(billingSql.replace(/^--.*$/gm, '').replace(/\r?\n/g, ' '))
  const authSql = await readFile(
    new URL('../migrations/0003_auth.sql', import.meta.url),
    'utf8',
  )
  await env.DB.exec(authSql.replace(/^--.*$/gm, '').replace(/\r?\n/g, ' '))
  const tiersSql = await readFile(
    new URL('../migrations/0004_cloud_tiers.sql', import.meta.url),
    'utf8',
  )
  await env.DB.exec(tiersSql.replace(/^--.*$/gm, '').replace(/\r?\n/g, ' '))
  const librarySql = await readFile(
    new URL('../migrations/0005_library_sync.sql', import.meta.url),
    'utf8',
  )
  await env.DB.exec(librarySql.replace(/^--.*$/gm, '').replace(/\r?\n/g, ' '))
  const restoreSql = await readFile(
    new URL('../migrations/0006_restore_points.sql', import.meta.url),
    'utf8',
  )
  await env.DB.exec(restoreSql.replace(/^--.*$/gm, '').replace(/\r?\n/g, ' '))
  const grantedSql = await readFile(
    new URL('../migrations/0007_granted_plans.sql', import.meta.url),
    'utf8',
  )
  await env.DB.exec(grantedSql.replace(/^--.*$/gm, '').replace(/\r?\n/g, ' '))
  const listsSql = await readFile(
    new URL('../migrations/0008_achievement_lists.sql', import.meta.url),
    'utf8',
  )
  await env.DB.exec(listsSql.replace(/^--.*$/gm, '').replace(/\r?\n/g, ' '))
  alice = await signIn('fixture-alice', 'Desktop')
  laptop = await signIn('fixture-alice', 'Laptop')
  bob = await signIn('fixture-bob', 'Other account')
})
after(async () => {
  await dispose?.()
})

test('local identity is separate from fail-closed production identity and rejects browser access', async () => {
  assert.equal(alice.accountId, laptop.accountId)
  assert.notEqual(alice.accountId, bob.accountId)
  const response = await production.fetch(
    new Request('https://cloud.example/v1/login', {
      method: 'POST',
      body: JSON.stringify({ proof: 'fixture-alice' }),
    }),
    env,
  )
  await result(response, 503)
  await result(
    await production.fetch(
      new Request('https://cloud.example/v1/account', {
        headers: { authorization: `Bearer ${alice.token}` },
      }),
      env,
    ),
    503,
  )
  await result(
    await worker.fetch(
      new Request('https://example.com/dev/login', { method: 'POST' }),
      env,
    ),
    403,
  )
  await result(
    await call('/v1/account', 'GET', undefined, alice, {
      origin: 'https://evil.example',
    }),
    403,
  )
  await result(await call('/v1/account'), 401)
})

test('free account cannot upload, active entitlement is server-authoritative and replay-safe', async () => {
  await result(await call('/v1/profiles', 'POST', { id: profile }, alice), 403)
  await entitlement(alice, 1)
  await entitlement(bob, 1)
  await entitlement(alice, 1, 0, 'expired', 0)
  const account = await result(
    await call('/v1/account', 'GET', undefined, alice),
  )
  assert.equal(account.entitlement, 'active')
  await result(await call('/v1/profiles', 'POST', { id: profile }, alice))
})

test('wrapped key initialization is immutable and contains no plaintext account key field', async () => {
  await result(
    await call('/v1/key', 'POST', { wrappedKey: 'A'.repeat(102) }, alice),
  )
  await result(
    await call('/v1/key', 'POST', { wrappedKey: 'A'.repeat(102) }, alice),
  )
  await result(
    await call('/v1/key', 'POST', { wrappedKey: 'B'.repeat(102) }, alice),
    409,
  )
})

test('object put/get verifies length/hash, preserves retry identity, and scopes grants by account/device/operation', async () => {
  const { objectId, payload, token } = await upload(alice)
  firstObject = objectId
  await result(
    await call(`/v1/objects/${objectId}`, 'PUT', payload, alice, {
      'x-transfer-grant': token,
    }),
  )
  assert.equal(
    (await result(await call('/v1/account', 'GET', undefined, alice)))
      .used_bytes,
    payload.length,
  )
  await result(
    await call(`/v1/objects/${objectId}`, 'GET', undefined, alice, {
      'x-transfer-grant': token,
    }),
    403,
  )
  await result(
    await call(`/v1/objects/${objectId}`, 'PUT', payload, laptop, {
      'x-transfer-grant': token,
    }),
    403,
  )
  await result(
    await call('/v1/grants', 'POST', { objectId, operation: 'get' }, bob),
    404,
  )
  const download = await grant(alice, objectId, 'get')
  const response = await call(
    `/v1/objects/${objectId}`,
    'GET',
    undefined,
    alice,
    { 'x-transfer-grant': download },
  )
  assert.equal(response.status, 200)
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), payload)
  const corrupt = payload.slice()
  corrupt[50] ^= 1
  await result(
    await call(`/v1/objects/${objectId}`, 'PUT', corrupt, alice, {
      'x-transfer-grant': token,
    }),
    400,
  )
  await result(
    await call(
      '/v1/objects/reserve',
      'POST',
      { id: objectId, size: 100, digest: '0'.repeat(64) },
      alice,
    ),
    409,
  )
})

test('quota reservations are atomic including concurrent attempts and malformed size/ID rejected', async () => {
  await entitlement(bob, 2, Date.now() + 86_400_000, 'active', 100)
  const payload = ciphertext()
  const requests = [1, 2].map(() =>
    call(
      '/v1/objects/reserve',
      'POST',
      { id: crypto.randomUUID(), size: 100, digest: '1'.repeat(64) },
      bob,
    ),
  )
  const responses = await Promise.all(requests)
  assert.deepEqual(responses.map((x) => x.status).sort(), [200, 409])
  assert.equal(
    (await result(await call('/v1/account', 'GET', undefined, bob))).used_bytes,
    payload.length,
  )
  await result(
    await call(
      '/v1/objects/reserve',
      'POST',
      { id: '../escape', size: 100, digest: '1'.repeat(64) },
      alice,
    ),
    400,
  )
  await result(
    await call(
      '/v1/objects/reserve',
      'POST',
      { id: crypto.randomUUID(), size: 5_000_000, digest: '1'.repeat(64) },
      alice,
    ),
    400,
  )
})

test('snapshot commit requires complete ready object set and head CAS, retry is idempotent', async () => {
  const missing = await reserve(alice, ciphertext())
  await result(
    await call('/v1/snapshots', 'POST', snapshotBody(missing, null), alice),
    409,
  )
  const history = await result(
    await call(`/v1/profiles/${profile}/history`, 'GET', undefined, alice),
  )
  assert.equal(history.head, null)
  committedBody = snapshotBody(firstObject, null)
  firstSnapshot = committedBody.id as string
  await result(await call('/v1/snapshots', 'POST', committedBody, alice))
  assert.equal(
    (await result(await call('/v1/snapshots', 'POST', committedBody, alice)))
      .duplicate,
    true,
  )
  await result(
    await call(
      '/v1/snapshots',
      'POST',
      { ...committedBody, contentId: '2'.repeat(64) },
      alice,
    ),
    409,
  )
  await result(
    await call(
      '/v1/snapshots',
      'POST',
      snapshotBody(firstObject, null),
      laptop,
    ),
    409,
  )
})

test('two devices cannot both advance the same head; preserved non-head branches do not overwrite', async () => {
  const a = snapshotBody(firstObject, firstSnapshot)
  const b = snapshotBody(firstObject, firstSnapshot)
  const results = await Promise.all([
    call('/v1/snapshots', 'POST', a, alice),
    call('/v1/snapshots', 'POST', b, laptop),
  ])
  assert.deepEqual(results.map((x) => x.status).sort(), [200, 409])
  const head = (
    await result(
      await call(`/v1/profiles/${profile}/history`, 'GET', undefined, alice),
    )
  ).head as string
  await result(
    await call(
      '/v1/snapshots',
      'POST',
      {
        ...snapshotBody(firstObject, head, firstSnapshot),
        advance: false,
        preserved: true,
      },
      laptop,
    ),
  )
  assert.equal(
    (
      await result(
        await call(`/v1/profiles/${profile}/history`, 'GET', undefined, alice),
      )
    ).head,
    head,
  )
})

test('expired tokens/grants and revoked devices lose access, revoked IDs cannot reauthenticate', async () => {
  const temporary = await signIn('fixture-alice', 'Disposable')
  await env.DB.prepare('UPDATE sessions SET expires_at=0 WHERE device_id=?')
    .bind(temporary.deviceId)
    .run()
  await result(await call('/v1/account', 'GET', undefined, temporary), 401)
  const token = await grant(alice, firstObject, 'get')
  await env.DB.prepare('UPDATE grants SET expires_at=0').run()
  await result(
    await call(`/v1/objects/${firstObject}`, 'GET', undefined, alice, {
      'x-transfer-grant': token,
    }),
    403,
  )
  await result(
    await call(
      `/v1/devices/${laptop.deviceId}/revoke`,
      'POST',
      { confirm: true },
      alice,
    ),
  )
  await result(await call('/v1/account', 'GET', undefined, laptop), 401)
  await result(
    await call('/dev/login', 'POST', {
      proof: 'fixture-alice',
      deviceId: laptop.deviceId,
      deviceName: 'Laptop',
      platform: 'test',
    }),
    403,
  )
})

test('history keeps the plan window, head and preserved branches; a downgrade protects older snapshots until an explicit trim', async () => {
  const history = async () =>
    (
      await result(
        await call(`/v1/profiles/${profile}/history`, 'GET', undefined, alice),
      )
    ).snapshots as { id: string; preserved: number; state: string }[]
  let head = (
    await result(
      await call(`/v1/profiles/${profile}/history`, 'GET', undefined, alice),
    )
  ).head as string
  for (let i = 0; i < 4; i++) {
    const body = snapshotBody(firstObject, head)
    await result(await call('/v1/snapshots', 'POST', body, alice))
    head = body.id
  }
  // Everything except the head is older than the Cloud tier's 30-day window.
  await env.DB.prepare(
    'UPDATE snapshots SET created_at=? WHERE account_id=? AND id<>?',
  )
    .bind(Date.now() - 31 * 86_400_000, alice.accountId, head)
    .run()
  // A downgrade protects existing snapshots: nothing is pruned automatically.
  await env.DB.prepare(
    'UPDATE accounts SET history_protect_before=? WHERE id=?',
  )
    .bind(Date.now(), alice.accountId)
    .run()
  const deletedBefore = (await history()).filter(
    (x) => x.state === 'deleted',
  ).length
  await maintain(env)
  assert.equal(
    (await history()).filter((x) => x.state === 'deleted').length,
    deletedBefore,
  )
  // The trim needs confirmation, then lifts the protection and applies the window.
  await result(await call('/v1/retention', 'POST', {}, alice), 400)
  await result(await call('/v1/retention', 'POST', { confirm: true }, alice))
  assert.equal(
    (
      await env.DB.prepare(
        'SELECT history_protect_before AS p FROM accounts WHERE id=?',
      )
        .bind(alice.accountId)
        .first<{ p: number }>()
    )?.p,
    0,
  )
  const unused = await upload(alice)
  await env.DB.prepare('UPDATE objects SET lease_until=0 WHERE id=?')
    .bind(unused.objectId)
    .run()
  const orphan = `accounts/${alice.accountId}/objects/${crypto.randomUUID()}`
  await env.OBJECTS.put(orphan, ciphertext())
  await maintain(env)
  assert.equal(await env.OBJECTS.head(orphan), null)
  assert.equal(
    await env.OBJECTS.head(
      `accounts/${alice.accountId}/objects/${unused.objectId}`,
    ),
    null,
  )
  const after = await result(
    await call(`/v1/profiles/${profile}/history`, 'GET', undefined, alice),
  )
  assert.equal(after.head, head)
  const snapshots = after.snapshots as { preserved: number; state: string }[]
  assert.ok(snapshots.some((x) => x.state === 'deleted'))
  assert.ok(snapshots.some((x) => x.preserved === 1 && x.state === 'ready'))
})

test('authorization fence rolls back an entire publication batch after session revocation', async () => {
  const session = await signIn('fixture-alice', 'Revocation race')
  const tokenHash = await hash(session.token)
  await env.DB.prepare('UPDATE sessions SET revoked=1 WHERE token_hash=?')
    .bind(tokenHash)
    .run()
  const uniqueProfile = crypto.randomUUID()
  await assert.rejects(
    env.DB.batch([
      env.DB.prepare('INSERT INTO profiles(account_id,id) VALUES(?,?)').bind(
        alice.accountId,
        uniqueProfile,
      ),
      env.DB.prepare(
        'INSERT INTO authorization_checks(token_hash) VALUES(?)',
      ).bind(tokenHash),
    ]),
  )
  assert.equal(
    await env.DB.prepare('SELECT id FROM profiles WHERE id=?')
      .bind(uniqueProfile)
      .first(),
    null,
  )
})

test('malformed JSON, oversized bodies and ciphertext without an envelope fail closed', async () => {
  await result(
    await worker.fetch(
      new Request('http://127.0.0.1/v1/key', {
        method: 'POST',
        headers: { authorization: `Bearer ${alice.token}` },
        body: '{',
      }),
      env,
    ),
    400,
  )
  const payload = new Uint8Array(100)
  const objectId = await reserve(alice, payload)
  const token = await grant(alice, objectId, 'put')
  await result(
    await call(`/v1/objects/${objectId}`, 'PUT', payload, alice, {
      'x-transfer-grant': token,
    }),
    400,
  )
  await result(
    await call(`/v1/objects/${objectId}`, 'PUT', payload, alice, {
      'x-transfer-grant': token,
      'content-length': '999999999',
    }),
    413,
  )
})

test('grace is download-only and expired accounts have encrypted objects actually deleted', async () => {
  await entitlement(alice, 2, Date.now() - 1000, 'cancelled')
  await grant(alice, firstObject, 'get')
  await result(
    await call(
      '/v1/grants',
      'POST',
      { objectId: firstObject, operation: 'put' },
      alice,
    ),
    403,
  )
  await result(await call('/v1/snapshots', 'POST', committedBody, alice), 403)
  await entitlement(alice, 3, Date.now() - 31 * 86_400_000, 'cancelled')
  await result(await call('/v1/profiles', 'GET', undefined, alice), 403)
  await maintain(env)
  assert.equal(
    (await env.OBJECTS.list({ prefix: `accounts/${alice.accountId}/` })).objects
      .length,
    0,
  )
  assert.equal(
    (
      await env.DB.prepare('SELECT used_bytes FROM accounts WHERE id=?')
        .bind(alice.accountId)
        .first<{ used_bytes: number }>()
    )?.used_bytes,
    0,
  )
  // An interrupted put arriving after deletion cannot resurrect accessible data.
  await env.OBJECTS.put(
    `accounts/${alice.accountId}/objects/${crypto.randomUUID()}`,
    ciphertext(),
  )
  await maintain(env)
  assert.equal(
    (await env.OBJECTS.list({ prefix: `accounts/${alice.accountId}/` })).objects
      .length,
    0,
  )
  await result(await call('/v1/account', 'GET', undefined, alice), 401)
  assert.equal(
    (
      await env.DB.prepare(
        'SELECT count(*) AS n FROM snapshots WHERE account_id=?',
      )
        .bind(alice.accountId)
        .first<{ n: number }>()
    )?.n,
    0,
  )
  assert.equal(
    (
      await env.DB.prepare(
        'SELECT count(*) AS n FROM devices WHERE account_id=?',
      )
        .bind(alice.accountId)
        .first<{ n: number }>()
    )?.n,
    0,
  )
})

async function reserveStatus(session: Session) {
  const payload = ciphertext()
  const response = await call(
    '/v1/objects/reserve',
    'POST',
    {
      id: crypto.randomUUID(),
      size: payload.length,
      digest: await hash(payload),
    },
    session,
  )
  return {
    status: response.status,
    error: ((await response.json()) as { error?: string }).error,
  }
}
test('the PC limit admits PCs that use the Cloud; sign-out or 30 idle days frees a slot; a downgrade pauses uploads only', async () => {
  const one = await signIn('fixture-carol', 'Carol 1'),
    two = await signIn('fixture-carol', 'Carol 2'),
    three = await signIn('fixture-carol', 'Carol 3')
  // The fixture entitlement uses the Cloud tier's 2 PCs.
  await entitlement(one, 1)
  await upload(one)
  await upload(two)
  assert.deepEqual(await reserveStatus(three), {
    status: 409,
    error: 'cloud_device_limit',
  })
  // Signing out revokes that PC's device, so it frees its slot at once and
  // the same device ID cannot come back.
  await result(await call('/v1/session/revoke', 'POST', {}, two))
  const reused = await call('/dev/login', 'POST', {
    proof: 'fixture-carol',
    deviceId: two.deviceId,
    deviceName: 'Carol 2',
    platform: 'test',
  })
  assert.equal((await result(reused, 403)).error, 'device_revoked')
  const kept = await upload(three)
  // A PC that has not used the Cloud for 30 days stops counting.
  const four = await signIn('fixture-carol', 'Carol 4')
  assert.equal((await reserveStatus(four)).status, 409)
  await env.DB.prepare(
    'UPDATE devices SET cloud_seen=? WHERE account_id=? AND id=?',
  )
    .bind(Date.now() - 31 * 86_400_000, one.accountId, one.deviceId)
    .run()
  await upload(four)
  const status = await result(await call('/v1/account', 'GET', undefined, four))
  assert.deepEqual(
    [status.level, status.devices_in_use, status.device_limit],
    ['cloud', 2, 2],
  )
  // A downgrade below the PCs in use pauses uploads for every PC; counted PCs
  // can still download, and nothing is deleted.
  await env.DB.prepare('UPDATE accounts SET device_limit=1 WHERE id=?')
    .bind(one.accountId)
    .run()
  assert.deepEqual(await reserveStatus(three), {
    status: 409,
    error: 'cloud_device_limit',
  })
  assert.ok(await grant(four, kept.objectId, 'get'))
  assert.ok(
    await env.DB.prepare('SELECT id FROM objects WHERE id=?')
      .bind(kept.objectId)
      .first(),
  )
})
test('Log out all devices revokes the calling PC only when asked; a password change keeps it', async () => {
  const device = async (session: Session) =>
    (
      await env.DB.prepare(
        'SELECT revoked FROM devices WHERE account_id=? AND id=?',
      )
        .bind(session.accountId, session.deviceId)
        .first<{ revoked: number }>()
    )?.revoked
  const a = await signIn('fixture-dave', 'Dave 1'),
    b = await signIn('fixture-dave', 'Dave 2')
  await result(
    await call('/v1/session/revoke-all', 'POST', { confirm: true }, a),
  )
  assert.deepEqual([await device(a), await device(b)], [0, 0])
  const c = await signIn('fixture-dave', 'Dave 3')
  await result(
    await call(
      '/v1/session/revoke-all',
      'POST',
      { confirm: true, revokeDevice: true },
      c,
    ),
  )
  assert.deepEqual(
    [await device(a), await device(b), await device(c)],
    [0, 0, 1],
  )
})
test('library sync: one library profile per account, kind-checked objects, an over-quota allowance, daily compaction and rate limits', async () => {
  const desk = await signIn('fixture-dana', 'Dana desk'),
    couch = await signIn('fixture-dana', 'Dana couch')
  await entitlement(desk, 1, Date.now() + 86_400_000, 'active', 1024)
  const library = async (session: Session) =>
    result(await call('/v1/library', 'GET', undefined, session))
  assert.deepEqual(await library(desk), {
    id: null,
    head: null,
    head_snapshot: null,
  })
  // Two PCs proposing different IDs both end up with the first library profile.
  const first = crypto.randomUUID()
  assert.equal(
    (await result(await call('/v1/library', 'POST', { id: first }, desk))).id,
    first,
  )
  assert.equal(
    (
      await result(
        await call('/v1/library', 'POST', { id: crypto.randomUUID() }, couch),
      )
    ).id,
    first,
  )
  // The library profile is not a save profile.
  const saves = (await (
    await call('/v1/profiles', 'GET', undefined, desk)
  ).json()) as { id: string }[]
  assert.ok(!saves.some((x) => x.id === first))
  const savesProfile = crypto.randomUUID()
  await result(await call('/v1/profiles', 'POST', { id: savesProfile }, desk))
  async function put(session: Session, kind?: 'library') {
    const payload = ciphertext()
    const objectId = crypto.randomUUID()
    const reserved = await call(
      '/v1/objects/reserve',
      'POST',
      {
        id: objectId,
        size: payload.length,
        digest: await hash(payload),
        ...(kind ? { kind } : {}),
      },
      session,
    )
    if (reserved.status !== 200)
      return { objectId, status: reserved.status, error: '' }
    const token = await grant(session, objectId, 'put')
    await result(
      await call(`/v1/objects/${objectId}`, 'PUT', payload, session, {
        'x-transfer-grant': token,
      }),
    )
    return { objectId, status: 200, error: '' }
  }
  function commit(
    profileId: string,
    objectId: string,
    expected: string | null,
  ) {
    return {
      id: crypto.randomUUID(),
      profileId,
      parentId: expected,
      expectedHead: expected,
      advance: true,
      preserved: false,
      manifestObject: objectId,
      contentId: '2'.repeat(64),
      capturedAt: Date.now(),
      objects: [objectId],
    }
  }
  // Objects must match the profile's kind in both directions.
  const saveObject = (await put(desk)).objectId
  const libraryObject = (await put(desk, 'library')).objectId
  assert.equal(
    (
      await result(
        await call(
          '/v1/snapshots',
          'POST',
          commit(first, saveObject, null),
          desk,
        ),
        400,
      )
    ).error,
    'object_kind_mismatch',
  )
  assert.equal(
    (
      await result(
        await call(
          '/v1/snapshots',
          'POST',
          commit(savesProfile, libraryObject, null),
          desk,
        ),
        400,
      )
    ).error,
    'object_kind_mismatch',
  )
  // The same object ID cannot change kind on retry.
  const retry = await call(
    '/v1/objects/reserve',
    'POST',
    {
      id: libraryObject,
      size: 100,
      digest: (
        await env.DB.prepare('SELECT digest FROM objects WHERE id=?')
          .bind(libraryObject)
          .first<{ digest: string }>()
      )?.digest,
    },
    desk,
  )
  assert.equal(retry.status, 409)
  // Three library versions: the head stays, and older versions are compacted
  // to the newest one per UTC day.
  let head: string | null = null
  const versions: string[] = []
  for (const objectId of [
    libraryObject,
    (await put(desk, 'library')).objectId,
    (await put(couch, 'library')).objectId,
  ]) {
    const body = commit(first, objectId, head)
    await result(await call('/v1/snapshots', 'POST', body, desk))
    head = body.id
    versions.push(body.id)
  }
  assert.equal((await library(couch)).head, head)
  const day = Math.floor(Date.now() / 86_400_000) - 2
  await env.DB.prepare('UPDATE snapshots SET created_at=? WHERE id=?')
    .bind(day * 86_400_000 + 3_600_000, versions[0])
    .run()
  await env.DB.prepare('UPDATE snapshots SET created_at=? WHERE id=?')
    .bind(day * 86_400_000 + 7_200_000, versions[1])
    .run()
  await maintain(env)
  const states = Object.fromEntries(
    (
      (
        await result(
          await call(`/v1/profiles/${first}/history`, 'GET', undefined, desk),
        )
      ).snapshots as { id: string; state: string }[]
    ).map((x) => [x.id, x.state]),
  )
  assert.deepEqual(
    versions.map((x) => states[x]),
    ['deleted', 'ready', 'ready'],
  )
  // Over the save quota, saves pause but the library allowance still admits
  // library objects, and both count toward usage.
  await env.DB.prepare('UPDATE accounts SET used_bytes=quota_bytes WHERE id=?')
    .bind(desk.accountId)
    .run()
  assert.deepEqual(await reserveStatus(desk), {
    status: 409,
    error: 'quota_or_entitlement',
  })
  assert.equal((await put(desk, 'library')).status, 200)
  const usage = await env.DB.prepare(
    'SELECT used_bytes AS used,quota_bytes AS quota,library_bytes AS library FROM accounts WHERE id=?',
  )
    .bind(desk.accountId)
    .first<{ used: number; quota: number; library: number }>()
  assert.equal(usage?.used, (usage?.quota ?? 0) + 100)
  assert.ok((usage?.library ?? 0) >= 100)
  // Library requests are rate limited per account.
  await env.DB.prepare(
    'UPDATE identity_limits SET attempts=? WHERE key_hash=? AND window_start=?',
  )
    .bind(
      300,
      await hash(`library:${desk.accountId}`),
      Math.floor(Date.now() / 900_000) * 900_000,
    )
    .run()
  assert.equal(
    (await result(await call('/v1/library', 'GET', undefined, couch), 429))
      .error,
    'cloud_rate_limited',
  )
  await env.DB.prepare('DELETE FROM identity_limits WHERE key_hash=?')
    .bind(await hash(`library:${desk.accountId}`))
    .run()
  // Grace is download-only for the library too.
  await entitlement(desk, 2, Date.now() - 1000)
  assert.equal((await library(couch)).head, head)
  assert.equal(
    (
      await result(
        await call('/v1/library', 'POST', { id: crypto.randomUUID() }, couch),
        403,
      )
    ).error,
    'entitlement_inactive',
  )
})

test('restore points: Plus pins with limits survive pruning, the restore plan picks versions by date, and a downgrade makes pins read-only', async () => {
  const pc = await signIn('fixture-erin', 'Erin desk')
  const day = 86_400_000
  const plus = (version: number, tier: 'plus' | 'cloud', historyDays: number) =>
    call(
      '/dev/entitlement',
      'POST',
      {
        version,
        state: 'active',
        periodEnd: Date.now() + day,
        quota: 1024 * 1024,
        tier,
        historyDays,
      },
      pc,
    )
  await result(await plus(1, 'plus', 365))
  const objectId = (await upload(pc)).objectId
  async function versions(profileId: string, ages: number[]) {
    await result(await call('/v1/profiles', 'POST', { id: profileId }, pc))
    const ids: string[] = []
    let head: string | null = null
    for (const age of ages) {
      const body: { id: string } & Record<string, unknown> = {
        ...snapshotBody(objectId, head),
        profileId,
        capturedAt: Date.now() - age * day,
      }
      await result(await call('/v1/snapshots', 'POST', body, pc))
      ids.push(body.id)
      head = body.id
    }
    return ids
  }
  const pin = (snapshot: string, labelCt: unknown = 'bGFiZWw') =>
    call(`/v1/snapshots/${snapshot}/pin`, 'POST', { labelCt }, pc)
  const game = crypto.randomUUID()
  const saves = await versions(game, [12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1])

  // Ten per save profile.
  for (const id of saves.slice(0, 10)) await result(await pin(id))
  assert.equal(
    (await result(await pin(saves[10]), 409)).error,
    'cloud_pin_limit',
  )
  // Pinning a pinned version renames it; labels must be sealed text.
  await result(await pin(saves[0], 'cmVuYW1lZA'))
  assert.equal(
    (await result(await pin(saves[1], 'not a label'), 400)).error,
    'invalid_label',
  )
  await result(
    await call(
      `/v1/snapshots/${saves[1]}/pin`,
      'PATCH',
      { labelCt: 'bmV3' },
      pc,
    ),
  )
  assert.equal(
    (
      await result(
        await call(
          `/v1/snapshots/${saves[11]}/pin`,
          'PATCH',
          { labelCt: 'eA' },
          pc,
        ),
        404,
      )
    ).error,
    'pin_unavailable',
  )

  // 200 per account: 19 more profiles with 10 pins each fill the account.
  await env.DB.batch(
    Array.from({ length: 19 }, () => crypto.randomUUID()).flatMap((p) => [
      env.DB.prepare('INSERT INTO profiles(account_id,id) VALUES(?,?)').bind(
        pc.accountId,
        p,
      ),
      ...Array.from({ length: 10 }, () =>
        env.DB.prepare(
          'INSERT INTO snapshots(account_id,id,profile_id,device_id,advance,preserved,manifest_object,content_id,captured_at,created_at,pinned_at) VALUES(?,?,?,?,0,0,?,?,1,1,1)',
        ).bind(
          pc.accountId,
          crypto.randomUUID(),
          p,
          pc.deviceId,
          objectId,
          '3'.repeat(64),
        ),
      ),
    ]),
  )
  const old = crypto.randomUUID()
  const [ancient] = await versions(old, [400])
  assert.equal((await result(await pin(ancient), 409)).error, 'cloud_pin_limit')
  await result(
    await call(`/v1/snapshots/${saves[9]}/pin`, 'DELETE', undefined, pc),
  )
  await result(await pin(ancient))
  const listed = await result(await call('/v1/pins', 'GET', undefined, pc))
  assert.equal((listed.pins as unknown[]).length, 200)
  assert.equal(listed.read_only, false)
  assert.equal(
    (listed.pins as { id: string; label_ct: string }[]).find(
      (x) => x.id === saves[0],
    )?.label_ct,
    'cmVuYW1lZA',
  )

  // Pruning keeps pins beyond the window; an unpinned old version goes.
  await env.DB.prepare(
    'UPDATE snapshots SET created_at=? WHERE account_id=? AND id IN(?,?,?)',
  )
    .bind(Date.now() - 400 * day, pc.accountId, saves[0], saves[9], ancient)
    .run()
  await maintain(env)
  const state = async (id: string) =>
    (
      await env.DB.prepare(
        'SELECT state FROM snapshots WHERE account_id=? AND id=?',
      )
        .bind(pc.accountId, id)
        .first<{ state: string }>()
    )?.state
  assert.equal(await state(saves[0]), 'ready')
  assert.equal(await state(ancient), 'ready')
  assert.equal(await state(saves[9]), 'deleted')

  // The restore plan: per profile, the newest version captured at or before
  // the time; a pinned version older than the window is still eligible.
  const plan = (at: number, profiles: string[]) =>
    call('/v1/restore-plan', 'POST', { at, profiles }, pc)
  const picked = (
    (await result(await plan(Date.now() - 4.5 * day, [game, old])))
      .versions as {
      id: string
      profile_id: string
    }[]
  ).map((x): [string, string] => [x.profile_id, x.id])
  assert.deepEqual(
    new Map(picked),
    new Map([
      [game, saves[7]],
      [old, ancient],
    ]),
  )
  assert.equal(
    (await result(await plan(Date.now() - 366 * day, [game]), 400)).error,
    'cloud_restore_plan_outside_window',
  )
  assert.equal(
    (await result(await plan(Date.now() + day, [game]), 400)).error,
    'cloud_restore_plan_outside_window',
  )

  // Downgrade to Cloud: pins stay, read-only; restore plans and new pins are Plus.
  await result(await plus(2, 'cloud', 30))
  assert.equal(
    (await result(await pin(saves[11]), 403)).error,
    'cloud_pin_plus_only',
  )
  assert.equal(
    (
      await result(
        await call(
          `/v1/snapshots/${saves[0]}/pin`,
          'PATCH',
          { labelCt: 'eA' },
          pc,
        ),
        403,
      )
    ).error,
    'cloud_pin_plus_only',
  )
  assert.equal(
    (await result(await plan(Date.now() - day, [game]), 403)).error,
    'cloud_restore_plus_only',
  )
  // The newest Cloud version of every save stays part of Cloud: no date, any PC.
  const newest = (await result(
    await call(
      '/v1/restore-plan',
      'POST',
      { latest: true, profiles: [game] },
      pc,
    ),
  )) as { versions: { profile_id: string }[] }
  assert.deepEqual(
    newest.versions.map((v) => v.profile_id),
    [game],
  )
  await maintain(env)
  const after = await result(await call('/v1/pins', 'GET', undefined, pc))
  assert.equal(after.read_only, true)
  assert.equal((after.pins as unknown[]).length, 200)
  assert.equal(await state(saves[0]), 'ready')
  // Deleting a pin still works, to free space.
  await result(
    await call(`/v1/snapshots/${saves[1]}/pin`, 'DELETE', undefined, pc),
  )
})

// ---- Granted plans ----
const GRANT_DAY = 86_400_000
async function addGrant(
  accountId: string,
  plan: 'cloud' | 'plus',
  from: number,
  until: number,
) {
  // The administrator's own SQL (scripts/grant-plan.ts), as it would be run against D1.
  await env.DB.exec(
    grantSql(
      {
        account: accountId,
        plan,
        startsAt: from,
        endsAt: until,
        reason: 'test grant',
      },
      Math.min(from, Date.now()),
    ),
  )
}
async function accountView(session: Session) {
  return result(await call('/v1/account', 'GET', undefined, session))
}

test('a granted plan: the device, history and pin limits follow it, and they fall back when it ends, without deleting anything', async () => {
  const one = await signIn('fixture-grace-grant', 'Grant 1'),
    two = await signIn('fixture-grace-grant', 'Grant 2'),
    three = await signIn('fixture-grace-grant', 'Grant 3')
  // A paid Cloud plan (the fixture entitlement uses the Cloud tier's 2 PCs and 30 days).
  await entitlement(one, 1, Date.now() + 5 * GRANT_DAY)
  const first = await upload(one)
  await upload(two)
  const game = crypto.randomUUID()
  await result(await call('/v1/profiles', 'POST', { id: game }, one))
  const made: string[] = []
  let head: string | null = null
  for (let i = 0; i < 3; i++) {
    const body: { id: string } & Record<string, unknown> = {
      ...snapshotBody(first.objectId, head),
      profileId: game,
      capturedAt: Date.now() - (100 - i) * GRANT_DAY,
    }
    await result(await call('/v1/snapshots', 'POST', body, one))
    made.push(body.id)
    head = body.id
  }
  const pin = (snapshot: string) =>
    call(`/v1/snapshots/${snapshot}/pin`, 'POST', { labelCt: 'bGFiZWw' }, one)
  const restoreAt = (daysAgo: number) =>
    call(
      '/v1/restore-plan',
      'POST',
      { at: Date.now() - daysAgo * GRANT_DAY, profiles: [game] },
      one,
    )

  // Without a grant: Cloud. Third PC refused, no pins, no restore at a date.
  let view = await accountView(one)
  assert.deepEqual(
    [view.level, view.granted, view.device_limit, view.history_days],
    ['cloud', false, 2, 30],
  )
  assert.deepEqual(await reserveStatus(three), {
    status: 409,
    error: 'cloud_device_limit',
  })
  assert.equal(
    (await result(await pin(made[0]), 403)).error,
    'cloud_pin_plus_only',
  )
  assert.equal(
    (await result(await restoreAt(50), 403)).error,
    'cloud_restore_plus_only',
  )

  // A Plus grant: the same account is Plus (granted) with Plus limits, in every check.
  await addGrant(
    one.accountId,
    'plus',
    Date.now() - 1000,
    Date.now() + 10 * GRANT_DAY,
  )
  view = await accountView(one)
  assert.deepEqual(
    [
      view.level,
      view.granted,
      view.device_limit,
      view.history_days,
      view.quota_bytes,
    ],
    ['plus', true, 5, 365, 25 * 1024 ** 3],
  )
  assert.equal('grant_until' in view || 'grant_quota_bytes' in view, false)
  assert.equal((await reserveStatus(three)).status, 200)
  await result(await pin(made[0]))
  await result(await restoreAt(50))
  const pins = await result(await call('/v1/pins', 'GET', undefined, one))
  assert.equal(pins.read_only, false)
  // The history window is the granted plan's: a 100-day-old version is kept.
  await env.DB.prepare(
    'UPDATE snapshots SET created_at=? WHERE account_id=? AND id=?',
  )
    .bind(Date.now() - 100 * GRANT_DAY, one.accountId, made[1])
    .run()
  await maintain(env)
  const state = async (id: string) =>
    (
      await env.DB.prepare(
        'SELECT state FROM snapshots WHERE account_id=? AND id=?',
      )
        .bind(one.accountId, id)
        .first<{ state: string }>()
    )?.state
  assert.equal(await state(made[1]), 'ready')
  // The database checks follow the grant too (quota and access).
  const rows = await env.DB.prepare(
    'SELECT grant_until,grant_quota_bytes FROM accounts WHERE id=?',
  )
    .bind(one.accountId)
    .first<{ grant_until: number; grant_quota_bytes: number }>()
  assert.ok(rows && rows.grant_until > Date.now())
  assert.equal(rows.grant_quota_bytes, 25 * 1024 ** 3)

  // The grant ends (its download-only grace passes too): back to the paid Cloud plan.
  await env.DB.prepare(
    'UPDATE account_grants SET starts_at=?,ends_at=? WHERE account_id=?',
  )
    .bind(
      Date.now() - 50 * GRANT_DAY,
      Date.now() - 40 * GRANT_DAY,
      one.accountId,
    )
    .run()
  view = await accountView(one)
  assert.deepEqual(
    [view.level, view.granted, view.device_limit, view.history_days],
    ['cloud', false, 2, 30],
  )
  // Pins become restore and delete only; new ones and restore at a date are Plus again.
  const after = await result(await call('/v1/pins', 'GET', undefined, one))
  assert.equal(after.read_only, true)
  assert.equal((after.pins as unknown[]).length, 1)
  assert.equal(
    (await result(await pin(made[2]), 403)).error,
    'cloud_pin_plus_only',
  )
  assert.equal(
    (await result(await restoreAt(50), 403)).error,
    'cloud_restore_plus_only',
  )
  // The PC limit is Cloud's again: three PCs now use the Cloud, so uploads pause for every PC.
  assert.deepEqual(await reserveStatus(one), {
    status: 409,
    error: 'cloud_device_limit',
  })
  const marks = await env.DB.prepare(
    'SELECT history_protect_before AS p, grant_until AS g FROM accounts WHERE id=?',
  )
    .bind(one.accountId)
    .first<{ p: number; g: number }>()
  assert.ok(marks && marks.p > 0)
  assert.equal(marks.g, 0)
  // History is trimmed to Cloud's window only on the person's explicit trim: nothing is pruned before it.
  await maintain(env)
  assert.equal(await state(made[1]), 'ready')
  assert.equal(await state(made[0]), 'ready')
  await result(await call('/v1/retention', 'POST', { confirm: true }, one))
  await maintain(env)
  assert.equal(await state(made[1]), 'deleted')
  assert.equal(await state(made[0]), 'ready', 'the pinned version is kept')
  // The grant row is the record: it stays.
  assert.equal(
    (
      await env.DB.prepare(
        'SELECT count(*) AS n FROM account_grants WHERE account_id=?',
      )
        .bind(one.accountId)
        .first<{ n: number }>()
    )?.n,
    1,
  )
})

test('a granted plan on a free account admits uploads in the database checks, and a Paddle-style entitlement event or the maintenance pass never removes the grant', async () => {
  const pc = await signIn('fixture-grant-free', 'Free with grant')
  assert.deepEqual(await reserveStatus(pc), {
    status: 403,
    error: 'entitlement_inactive',
  })
  await addGrant(
    pc.accountId,
    'plus',
    Date.now() - 1000,
    Date.now() + 30 * GRANT_DAY,
  )
  await upload(pc)
  const count = async () =>
    (
      await env.DB.prepare(
        'SELECT count(*) AS n FROM account_grants WHERE account_id=?',
      )
        .bind(pc.accountId)
        .first<{ n: number }>()
    )?.n
  assert.equal(await count(), 1)
  // A Cloud entitlement arrives (the same write a Paddle projection makes), then maintenance runs.
  await entitlement(pc, 1, Date.now() + 5 * GRANT_DAY)
  await maintain(env)
  assert.equal(await count(), 1)
  let view = await accountView(pc)
  assert.deepEqual([view.level, view.granted], ['plus', true])
  // The paid plan lapsing past its own grace changes nothing while the grant lasts, and the account is not
  // marked for deletion.
  await entitlement(pc, 2, Date.now() - 40 * GRANT_DAY, 'cancelled')
  await maintain(env)
  view = await accountView(pc)
  assert.deepEqual([view.level, view.granted], ['plus', true])
  assert.equal(
    (
      await env.DB.prepare('SELECT status FROM accounts WHERE id=?')
        .bind(pc.accountId)
        .first<{ status: string }>()
    )?.status,
    'active',
  )
  assert.equal(await count(), 1)
})

test('no code path other than the administrator tool writes to account_grants', async () => {
  const { readdir } = await import('node:fs/promises')
  const walk = async (dir: URL): Promise<URL[]> => {
    const found: URL[] = []
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const child = new URL(entry.name + (entry.isDirectory() ? '/' : ''), dir)
      if (entry.isDirectory()) found.push(...(await walk(child)))
      else if (entry.name.endsWith('.ts')) found.push(child)
    }
    return found
  }
  for (const file of await walk(new URL('../src/', import.meta.url))) {
    const source = await readFile(file, 'utf8')
    assert.doesNotMatch(
      source,
      /(INSERT\s+(OR\s+\w+\s+)?INTO|UPDATE|DELETE\s+FROM|REPLACE\s+INTO)\s+account_grants/i,
      `${file.pathname} must not write to account_grants`,
    )
  }
})
