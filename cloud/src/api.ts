import { access, authenticate, entitled, level } from './auth.ts'
import {
  bytes,
  digest,
  Fault,
  hash,
  id,
  integer,
  json,
  MAX_OBJECT,
  reply,
  requireValue,
  secret,
} from './http.ts'
import type { Actor, Env, IdentityProvider } from './types.ts'
import { ensureBillingDeletionSafe } from './billing/service.ts'
import {
  requireRecent,
  revokeCurrent,
  revokeAll,
  revokeDevice,
  audit,
  limitIdentity,
} from './identity/security.ts'
import { deletionConfigured } from './identity/deletion.ts'

interface CloudObject {
  id: string
  size: number
  digest: string
  state: string
}
export function objectKey(account: string, object: string): string {
  return `accounts/${account}/objects/${object}`
}

async function object(
  env: Env,
  actor: Actor,
  objectId: string,
): Promise<CloudObject> {
  const row = await env.DB.prepare(
    'SELECT id,size,digest,state FROM objects WHERE account_id=? AND id=?',
  )
    .bind(actor.account.id, objectId)
    .first<CloudObject>()
  requireValue(row && row.state !== 'deleting', 'object_unavailable', 404)
  return row
}

async function transfer(
  request: Request,
  env: Env,
  actor: Actor,
  objectId: string,
): Promise<Response> {
  const upload = request.method === 'PUT'
  entitled(actor, upload ? 'upload' : 'download')
  const grant = request.headers.get('x-transfer-grant')
  requireValue(grant && /^[0-9a-f]{64}$/.test(grant), 'grant_required', 403)
  const allowed = await env.DB.prepare(
    'SELECT hash FROM grants WHERE hash=? AND account_id=? AND device_id=? AND object_id=? AND operation=? AND expires_at>?',
  )
    .bind(
      await hash(grant),
      actor.account.id,
      actor.device,
      objectId,
      upload ? 'put' : 'get',
      Date.now(),
    )
    .first()
  requireValue(allowed, 'grant_invalid', 403)
  const row = await object(env, actor, objectId)
  const key = objectKey(actor.account.id, objectId)
  if (!upload) {
    requireValue(row.state === 'ready', 'object_not_ready', 409)
    const stored = await env.OBJECTS.get(key)
    requireValue(stored && stored.size === row.size, 'object_unavailable', 503)
    return new Response(stored.body, {
      headers: {
        'content-type': 'application/octet-stream',
        'content-length': String(row.size),
        'cache-control': 'no-store',
        'x-content-sha256': row.digest,
      },
    })
  }
  const payload = await bytes(request, MAX_OBJECT)
  requireValue(
    payload.byteLength === row.size && (await hash(payload)) === row.digest,
    'content_mismatch',
  )
  // Opaque versioned encrypted envelopes only; authentication is verified by the client.
  requireValue(
    payload[0] === 83 &&
      payload[1] === 72 &&
      payload[2] === 67 &&
      payload[3] === 49,
    'envelope_required',
  )
  const fresh = await authenticate(request, env)
  entitled(fresh, 'upload')
  await env.OBJECTS.put(key, payload, {
    onlyIf: { etagDoesNotMatch: '*' },
    customMetadata: { digest: row.digest },
  })
  const stored = await env.OBJECTS.head(key)
  requireValue(
    stored?.size === row.size && stored.customMetadata?.digest === row.digest,
    'object_collision',
    409,
  )
  // Publish only while the account/device remains authorized. A deletion tombstone
  // is swept repeatedly, including late objects left by interrupted in-flight puts.
  const result = await env.DB.prepare(
    "UPDATE objects SET state='ready' WHERE account_id=? AND id=? AND state IN ('reserved','ready') AND EXISTS(SELECT 1 FROM accounts a JOIN devices d ON d.account_id=a.id JOIN sessions s ON s.account_id=a.id AND s.device_id=d.id WHERE a.id=? AND a.status='active' AND a.entitlement IN ('active','cancelled') AND a.period_end>? AND d.id=? AND d.revoked=0 AND s.token_hash=? AND s.revoked=0 AND s.expires_at>?)",
  )
    .bind(
      actor.account.id,
      objectId,
      actor.account.id,
      Date.now(),
      actor.device,
      actor.tokenHash,
      Date.now(),
    )
    .run()
  requireValue(result.meta.changes === 1, 'transfer_revoked', 403)
  return reply({ id: objectId, state: 'ready' })
}

export const CLOUD_DEVICE_WINDOW = 30 * 86_400_000
// A PC counts toward the plan's PC limit while it used Cloud transfer in the
// last 30 days and is not revoked. A new PC is admitted only below the limit.
// Above it (after a downgrade) uploads pause for every PC; counted PCs can
// still download.
async function cloudDevice(
  env: Env,
  actor: Actor,
  operation: 'upload' | 'download',
): Promise<void> {
  const now = Date.now(),
    since = now - CLOUD_DEVICE_WINDOW,
    account = actor.account.id
  const admitted = await env.DB.prepare(
    'UPDATE devices SET cloud_seen=? WHERE account_id=? AND id=? AND revoked=0 AND (cloud_seen>=? OR (SELECT count(*) FROM devices d WHERE d.account_id=? AND d.revoked=0 AND d.cloud_seen>=? AND d.id<>?)<?)',
  )
    .bind(
      now,
      account,
      actor.device,
      since,
      account,
      since,
      actor.device,
      actor.account.device_limit,
    )
    .run()
  requireValue(admitted.meta.changes === 1, 'cloud_device_limit', 409)
  if (operation === 'upload')
    requireValue(
      (await devicesInUse(env, account, now)) <= actor.account.device_limit,
      'cloud_device_limit',
      409,
    )
}
export async function devicesInUse(
  env: Env,
  account: string,
  now = Date.now(),
): Promise<number> {
  const row = await env.DB.prepare(
    'SELECT count(*) AS n FROM devices WHERE account_id=? AND revoked=0 AND cloud_seen>=?',
  )
    .bind(account, now - CLOUD_DEVICE_WINDOW)
    .first<{ n: number }>()
  return row?.n ?? 0
}
// Time-based history: snapshots older than the plan's window are pruned. The
// head, preserved conflict branches and snapshots protected by a downgrade stay.
export function pruneHistory(
  env: Env,
  account: string,
  days: number,
  protectBefore: number,
  now = Date.now(),
): D1PreparedStatement {
  return env.DB.prepare(
    "UPDATE snapshots SET state='deleting' WHERE account_id=? AND state='ready' AND preserved=0 AND id NOT IN(SELECT head FROM profiles WHERE account_id=? AND head IS NOT NULL) AND created_at<? AND created_at>=?",
  ).bind(account, account, now - days * 86_400_000, protectBefore)
}
// The library document changes often; versions older than a day are compacted
// to the newest one per UTC day. Heads, preserved versions and versions kept
// after a downgrade always stay.
export function compactLibrary(
  env: Env,
  account: string,
  protectBefore: number,
  now = Date.now(),
): D1PreparedStatement {
  return env.DB.prepare(
    "UPDATE snapshots SET state='deleting' WHERE account_id=? AND state='ready' AND preserved=0 AND profile_id IN(SELECT id FROM profiles WHERE account_id=? AND kind='library') AND id NOT IN(SELECT head FROM profiles WHERE account_id=? AND head IS NOT NULL) AND created_at<? AND created_at>=? AND EXISTS(SELECT 1 FROM snapshots t WHERE t.account_id=snapshots.account_id AND t.profile_id=snapshots.profile_id AND t.state='ready' AND t.created_at/86400000=snapshots.created_at/86400000 AND (t.created_at>snapshots.created_at OR (t.created_at=snapshots.created_at AND t.id>snapshots.id)))",
  ).bind(account, account, account, now - 86_400_000, protectBefore)
}
// Library routes are rate limited per account (15-minute windows). Save
// transfers are not: a large snapshot legitimately needs many requests.
const LIBRARY_REQUESTS = 300
const LIBRARY_COMMITS = 120
// A library document is at most 16 MiB of plaintext; allow envelope overhead.
const LIBRARY_SNAPSHOT_BYTES = 17 * 1024 * 1024

export async function api(
  request: Request,
  env: Env,
  identityProvider?: IdentityProvider,
): Promise<Response> {
  const actor = await authenticate(request, env)
  const account = actor.account.id
  const path = new URL(request.url).pathname
  const method = request.method
  if (method === 'POST' && path === '/v1/auth/security/check') {
    await requireRecent(request, env, actor, identityProvider)
    return reply({ verified: true })
  }
  if (method === 'GET' && path === '/v1/account') {
    const identity = await env.DB.prepare(
      'SELECT email,display_name,methods,mfa_required FROM account_identities WHERE account_id=?',
    )
      .bind(account)
      .first()
    return reply({
      ...actor.account,
      ...(identity ? { wrapped_key: null } : {}),
      identity,
      access_state: access(actor.account),
      level: level(actor.account),
      download_only: access(actor.account) === 'grace',
      devices_in_use: await devicesInUse(env, account),
    })
  }
  if (method === 'GET' && path === '/v1/key') {
    await requireRecent(request, env, actor, identityProvider)
    return reply({ ...actor.account, access_state: access(actor.account) })
  }
  if (method === 'POST' && path === '/v1/auth/security/refresh') {
    const identity = await requireRecent(request, env, actor, identityProvider)
    requireValue(identity, 'identity_required', 403)
    await env.DB.batch([
      env.DB.prepare(
        'UPDATE account_identities SET mfa_required=?,methods=?,updated_at=? WHERE account_id=?',
      ).bind(
        Number(identity.mfaEnrolled),
        JSON.stringify(identity.methods),
        Date.now(),
        account,
      ),
      env.DB.prepare(
        "UPDATE sessions SET revoked=1 WHERE account_id=? AND assurance='aal1' AND ?=1",
      ).bind(account, Number(identity.mfaEnrolled)),
    ])
    return reply({ verified: true })
  }
  if (method === 'POST' && path === '/v1/session/revoke') {
    await revokeCurrent(env, actor)
    return reply({ revoked: true })
  }
  if (method === 'POST' && path === '/v1/session/revoke-all') {
    const body = await json(request)
    requireValue(body.confirm === true, 'confirmation_required')
    await requireRecent(request, env, actor, identityProvider)
    await revokeAll(env, actor, body.revokeDevice === true)
    return reply({ revoked: true })
  }
  if (method === 'GET' && path === '/v1/devices') {
    return reply(
      (
        await env.DB.prepare(
          'SELECT id,name,platform,created_at,last_seen,revoked FROM devices WHERE account_id=? ORDER BY created_at,id LIMIT 100',
        )
          .bind(account)
          .all()
      ).results,
    )
  }
  const deviceRoute = path.match(/^\/v1\/devices\/([^/]+)\/revoke$/)
  if (method === 'POST' && deviceRoute) {
    const body = await json(request)
    requireValue(body.confirm === true, 'confirmation_required')
    await requireRecent(request, env, actor, identityProvider)
    await revokeDevice(env, actor, id(deviceRoute[1]))
    return reply({ revoked: true })
  }
  if (method === 'POST' && path === '/v1/account/delete') {
    await requireRecent(request, env, actor, identityProvider)
    // Provider deletion is enabled only when the server-side deletion worker is configured.
    const identity = await env.DB.prepare(
      'SELECT account_id FROM account_identities WHERE account_id=?',
    )
      .bind(account)
      .first()
    if (identity) deletionConfigured(env)
    requireValue(
      (await json(request)).confirm === true,
      'confirmation_required',
    )
    await ensureBillingDeletionSafe(env, account)
    const changes = [
      env.DB.prepare(
        "UPDATE accounts SET status='deleting',delete_after=? WHERE id=? AND status='active'",
      ).bind(Date.now(), account),
    ]
    if (identity)
      changes.push(
        env.DB.prepare(
          'INSERT INTO identity_deletions(account_id) VALUES(?) ON CONFLICT DO NOTHING',
        ).bind(account),
      )
    await env.DB.batch(changes)
    await audit(env, account, 'delete_requested')
    return reply({ state: 'deleting' })
  }
  requireValue(actor.account.status === 'active', 'account_unavailable', 403)
  if (method === 'POST' && path === '/v1/key') {
    await requireRecent(request, env, actor, identityProvider)
    const body = await json(request)
    requireValue(
      typeof body.wrappedKey === 'string' &&
        /^[A-Za-z0-9_-]{100,256}$/.test(body.wrappedKey),
      'invalid_wrapped_key',
    )
    const result = await env.DB.prepare(
      "UPDATE accounts SET wrapped_key=? WHERE id=? AND wrapped_key IS NULL AND status='active'",
    )
      .bind(body.wrappedKey, account)
      .run()
    if (!result.meta.changes)
      requireValue(
        actor.account.wrapped_key === body.wrappedKey,
        'key_already_initialized',
        409,
      )
    return reply({ initialized: true })
  }
  if (method === 'POST' && path === '/v1/retention') {
    // Explicit trim: applies the plan's history window now, including snapshots
    // kept after a downgrade. Freed objects are removed by the next maintenance.
    requireValue(
      (await json(request)).confirm === true,
      'confirmation_required',
    )
    await env.DB.batch([
      env.DB.prepare(
        'UPDATE accounts SET history_protect_before=0 WHERE id=?',
      ).bind(account),
      pruneHistory(env, account, actor.account.history_days, 0),
      env.DB.prepare(
        "DELETE FROM snapshot_objects WHERE account_id=? AND snapshot_id IN(SELECT id FROM snapshots WHERE account_id=? AND state='deleting')",
      ).bind(account, account),
      env.DB.prepare(
        "UPDATE snapshots SET state='deleted' WHERE account_id=? AND state='deleting'",
      ).bind(account),
    ])
    return reply({ historyDays: actor.account.history_days })
  }
  if (method === 'GET' && path === '/v1/profiles') {
    entitled(actor, 'download')
    return reply(
      (
        await env.DB.prepare(
          "SELECT id,head FROM profiles WHERE account_id=? AND kind='saves' ORDER BY id LIMIT 1000",
        )
          .bind(account)
          .all()
      ).results,
    )
  }
  if (method === 'POST' && path === '/v1/profiles') {
    entitled(actor, 'upload')
    const profile = id((await json(request)).id)
    const count = await env.DB.prepare(
      'SELECT count(*) AS n FROM profiles WHERE account_id=?',
    )
      .bind(account)
      .first<{ n: number }>()
    requireValue(count && count.n < 1000, 'profile_limit', 409)
    await env.DB.prepare(
      'INSERT INTO profiles(account_id,id) VALUES(?,?) ON CONFLICT DO NOTHING',
    )
      .bind(account, profile)
      .run()
    return reply({ id: profile })
  }
  if (path === '/v1/library' && (method === 'GET' || method === 'POST')) {
    entitled(actor, method === 'POST' ? 'upload' : 'download')
    await limitIdentity(
      env,
      `library:${account}`,
      LIBRARY_REQUESTS,
      'cloud_rate_limited',
    )
    if (method === 'POST') {
      // One library profile per account. Concurrent first syncs on two PCs
      // both end up with the same profile: the first insert wins.
      const proposed = id((await json(request)).id)
      const count = await env.DB.prepare(
        'SELECT count(*) AS n FROM profiles WHERE account_id=?',
      )
        .bind(account)
        .first<{ n: number }>()
      requireValue(count && count.n < 1001, 'profile_limit', 409)
      await env.DB.prepare(
        "INSERT INTO profiles(account_id,id,kind) VALUES(?,?,'library') ON CONFLICT DO NOTHING",
      )
        .bind(account, proposed)
        .run()
    }
    const library = await env.DB.prepare(
      "SELECT id,head FROM profiles WHERE account_id=? AND kind='library'",
    )
      .bind(account)
      .first<{ id: string; head: string | null }>()
    requireValue(method === 'GET' || library, 'library_unavailable', 409)
    const headSnapshot = library?.head
      ? await env.DB.prepare(
          'SELECT id,device_id,parent_id,manifest_object,content_id,captured_at,created_at,state FROM snapshots WHERE account_id=? AND id=?',
        )
          .bind(account, library.head)
          .first()
      : null
    return reply({
      id: library?.id ?? null,
      head: library?.head ?? null,
      head_snapshot: headSnapshot,
    })
  }
  const historyRoute = path.match(/^\/v1\/profiles\/([^/]+)\/history$/)
  const versionRoute = path.match(
    /^\/v1\/profiles\/([^/]+)\/snapshots\/([^/]+)$/,
  )
  if (method === 'GET' && versionRoute) {
    entitled(actor, 'download')
    const snapshot = await env.DB.prepare(
      'SELECT id,device_id,parent_id,manifest_object,content_id,captured_at,created_at,preserved,state FROM snapshots WHERE account_id=? AND profile_id=? AND id=?',
    )
      .bind(account, id(versionRoute[1]), id(versionRoute[2]))
      .first()
    requireValue(
      snapshot && snapshot.state === 'ready',
      'snapshot_unavailable',
      404,
    )
    return reply(snapshot)
  }
  if (method === 'GET' && historyRoute) {
    entitled(actor, 'download')
    const profile = id(historyRoute[1])
    const head = await env.DB.prepare(
      'SELECT head FROM profiles WHERE account_id=? AND id=?',
    )
      .bind(account, profile)
      .first()
    requireValue(head, 'profile_unavailable', 404)
    const cursor = new URL(request.url).searchParams.get('before')
    const before =
      cursor === null
        ? null
        : await env.DB.prepare(
            'SELECT id,created_at FROM snapshots WHERE account_id=? AND profile_id=? AND id=?',
          )
            .bind(account, profile, id(cursor))
            .first<{ id: string; created_at: number }>()
    requireValue(cursor === null || before, 'invalid_cursor')
    const results = (
      await env.DB.prepare(
        'SELECT id,device_id,parent_id,manifest_object,content_id,captured_at,created_at,preserved,state FROM snapshots WHERE account_id=? AND profile_id=? AND (created_at<? OR (created_at=? AND id>?)) ORDER BY created_at DESC,id LIMIT 100',
      )
        .bind(
          account,
          profile,
          before?.created_at ?? Number.MAX_SAFE_INTEGER,
          before?.created_at ?? Number.MAX_SAFE_INTEGER,
          before?.id ?? '',
        )
        .all()
    ).results
    const headSnapshot = await env.DB.prepare(
      'SELECT s.id,s.device_id,s.parent_id,s.manifest_object,s.content_id,s.captured_at,s.created_at,s.preserved,s.state FROM snapshots s JOIN profiles p ON p.account_id=s.account_id AND p.id=s.profile_id AND p.head=s.id WHERE p.account_id=? AND p.id=?',
    )
      .bind(account, profile)
      .first()
    return reply({
      ...head,
      head_snapshot: headSnapshot,
      snapshots: results,
      next: results.length === 100 ? results.at(-1)?.id : null,
    })
  }
  if (method === 'POST' && path === '/v1/objects/reserve') {
    entitled(actor, 'upload')
    await cloudDevice(env, actor, 'upload')
    const body = await json(request)
    const objectId = id(body.id)
    const size = integer(body.size, 44, MAX_OBJECT)
    const checksum = digest(body.digest)
    const kind = body.kind ?? 'save'
    requireValue(kind === 'save' || kind === 'library')
    const existing = await env.DB.prepare(
      'SELECT size,digest,state,kind FROM objects WHERE account_id=? AND id=?',
    )
      .bind(account, objectId)
      .first<CloudObject & { kind: string }>()
    if (existing) {
      requireValue(
        existing.size === size &&
          existing.digest === checksum &&
          existing.kind === kind &&
          existing.state !== 'deleting',
        'object_collision',
        409,
      )
      return reply({ id: objectId, state: existing.state })
    }
    const count = await env.DB.prepare(
      'SELECT count(*) AS n FROM objects WHERE account_id=? AND NOT EXISTS(SELECT 1 FROM snapshot_objects so WHERE so.account_id=objects.account_id AND so.object_id=objects.id)',
    )
      .bind(account)
      .first<{ n: number }>()
    requireValue(count && count.n < 8192, 'reservation_limit', 409)
    await env.DB.prepare(
      "INSERT INTO objects(account_id,id,size,digest,state,created_at,lease_until,kind) VALUES(?,?,?,?,'reserved',?,?,?)",
    )
      .bind(
        account,
        objectId,
        size,
        checksum,
        Date.now(),
        Date.now() + 3_600_000,
        kind,
      )
      .run()
    return reply({ id: objectId, state: 'reserved' })
  }
  if (method === 'POST' && path === '/v1/grants') {
    const body = await json(request)
    requireValue(body.operation === 'put' || body.operation === 'get')
    entitled(actor, body.operation === 'put' ? 'upload' : 'download')
    await cloudDevice(
      env,
      actor,
      body.operation === 'put' ? 'upload' : 'download',
    )
    const objectId = id(body.objectId)
    const row = await object(env, actor, objectId)
    requireValue(
      body.operation === 'put' || row.state === 'ready',
      'object_not_ready',
      409,
    )
    const grant = secret()
    const expires = Date.now() + 300_000
    await env.DB.batch([
      env.DB.prepare(
        'DELETE FROM grants WHERE account_id=? AND device_id=? AND object_id=? AND operation=?',
      ).bind(account, actor.device, objectId, body.operation),
      env.DB.prepare(
        'INSERT INTO grants(hash,account_id,device_id,object_id,operation,expires_at) VALUES(?,?,?,?,?,?)',
      ).bind(
        await hash(grant),
        account,
        actor.device,
        objectId,
        body.operation,
        expires,
      ),
      env.DB.prepare(
        'UPDATE objects SET lease_until=max(lease_until,?) WHERE account_id=? AND id=?',
      ).bind(expires, account, objectId),
    ])
    return reply({ grant, expiresAt: expires })
  }
  const objectRoute = path.match(/^\/v1\/objects\/([^/]+)$/)
  if (objectRoute && ['GET', 'PUT'].includes(method))
    return transfer(request, env, actor, id(objectRoute[1]))
  if (method === 'POST' && path === '/v1/snapshots')
    return commitSnapshot(request, env, actor)
  throw new Fault('not_found', 404)
}

async function commitSnapshot(
  request: Request,
  env: Env,
  actor: Actor,
): Promise<Response> {
  entitled(actor, 'upload')
  await cloudDevice(env, actor, 'upload')
  const body = await json(request)
  const snapshot = id(body.id)
  const profile = id(body.profileId)
  const parent = body.parentId === null ? null : id(body.parentId)
  const expected = body.expectedHead === null ? null : id(body.expectedHead)
  const manifest = id(body.manifestObject)
  const content = digest(body.contentId)
  const captured = integer(body.capturedAt, 0, Number.MAX_SAFE_INTEGER)
  requireValue(
    typeof body.advance === 'boolean' && typeof body.preserved === 'boolean',
  )
  requireValue(
    Array.isArray(body.objects) &&
      body.objects.length > 0 &&
      body.objects.length <= 8192,
  )
  const objects = body.objects.map(id).sort()
  requireValue(
    new Set(objects).size === objects.length && objects.includes(manifest),
    'invalid_objects',
  )
  const account = actor.account.id
  const existing = await env.DB.prepare(
    'SELECT * FROM snapshots WHERE account_id=? AND id=?',
  )
    .bind(account, snapshot)
    .first()
  if (existing) {
    const refs = (
      await env.DB.prepare(
        'SELECT object_id FROM snapshot_objects WHERE account_id=? AND snapshot_id=? ORDER BY object_id',
      )
        .bind(account, snapshot)
        .all<{ object_id: string }>()
    ).results.map((x) => x.object_id)
    requireValue(
      existing.state === 'ready' &&
        existing.profile_id === profile &&
        existing.parent_id === parent &&
        existing.expected_head === expected &&
        existing.manifest_object === manifest &&
        existing.content_id === content &&
        existing.captured_at === captured &&
        existing.advance === Number(body.advance) &&
        JSON.stringify(refs) === JSON.stringify(objects),
      'snapshot_collision',
      409,
    )
    return reply({ id: snapshot, state: 'ready', duplicate: true })
  }
  // Library and save data never mix: a snapshot's objects must match its
  // profile's kind, so the library allowance cannot carry save data.
  const target = await env.DB.prepare(
    'SELECT kind FROM profiles WHERE account_id=? AND id=?',
  )
    .bind(account, profile)
    .first<{ kind: string }>()
  requireValue(target, 'profile_unavailable', 404)
  const library = target.kind === 'library'
  if (library)
    await limitIdentity(
      env,
      `library-commit:${account}`,
      LIBRARY_COMMITS,
      'cloud_rate_limited',
    )
  const matching = await env.DB.prepare(
    'SELECT count(*) AS n,coalesce(sum(size),0) AS bytes FROM objects WHERE account_id=? AND kind=? AND id IN(SELECT value FROM json_each(?))',
  )
    .bind(account, library ? 'library' : 'save', JSON.stringify(objects))
    .first<{ n: number; bytes: number }>()
  requireValue(matching?.n === objects.length, 'object_kind_mismatch')
  requireValue(
    !library || matching.bytes <= LIBRARY_SNAPSHOT_BYTES,
    'library_too_large',
    413,
  )
  await env.DB.batch([
    env.DB.prepare(
      'INSERT INTO authorization_checks(token_hash) VALUES(?)',
    ).bind(actor.tokenHash),
    env.DB.prepare(
      'INSERT INTO snapshots(account_id,id,profile_id,device_id,parent_id,expected_head,advance,preserved,manifest_object,content_id,captured_at,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
    ).bind(
      account,
      snapshot,
      profile,
      actor.device,
      parent,
      expected,
      Number(body.advance),
      Number(body.preserved),
      manifest,
      content,
      captured,
      Date.now(),
    ),
    env.DB.prepare(
      'INSERT INTO snapshot_objects(account_id,snapshot_id,object_id) SELECT ?,?,value FROM json_each(?)',
    ).bind(account, snapshot, JSON.stringify(objects)),
    env.DB.prepare(
      'UPDATE snapshots SET preserved=1 WHERE account_id=? AND id=? AND ?=1',
    ).bind(account, expected, Number(body.preserved)),
    env.DB.prepare(
      'UPDATE profiles SET head=? WHERE account_id=? AND id=? AND ?=1',
    ).bind(snapshot, account, profile, Number(body.advance)),
  ])
  return reply({ id: snapshot, state: 'ready', duplicate: false })
}
