import {
  Fault,
  hash,
  id,
  integer,
  json,
  label,
  reply,
  requireValue,
  secret,
} from './http.ts'
import type {
  Account,
  Actor,
  BillingProvider,
  EntitlementEvent,
  Env,
  IdentityProvider,
} from './types.ts'

export const productionIdentity: IdentityProvider = {
  async verify() {
    throw new Fault('identity_not_configured', 503)
  },
}
export const productionBilling: BillingProvider = {
  async verify() {
    throw new Fault('billing_not_configured', 503)
  },
}

export function access(
  account: Account,
  now = Date.now(),
): 'active' | 'grace' | 'inactive' {
  if (
    account.status !== 'active' ||
    ['free', 'suspended', 'expired'].includes(account.entitlement)
  )
    return 'inactive'
  if (
    ['active', 'cancelled'].includes(account.entitlement) &&
    now < account.period_end
  )
    return 'active'
  if (now < account.period_end + account.grace_days * 86_400_000) return 'grace'
  return 'inactive'
}

export function entitled(actor: Actor, operation: 'upload' | 'download'): void {
  const state = access(actor.account)
  requireValue(
    state === 'active' || (operation === 'download' && state === 'grace'),
    'entitlement_inactive',
    403,
  )
}

export async function authenticate(request: Request, env: Env): Promise<Actor> {
  const token = request.headers
    .get('authorization')
    ?.match(/^Bearer ([0-9a-f]{64})$/)?.[1]
  requireValue(token, 'authentication_required', 401)
  const tokenHash = await hash(token)
  const session = await env.DB.prepare(
    'SELECT s.account_id,s.device_id FROM sessions s JOIN devices d ON d.account_id=s.account_id AND d.id=s.device_id WHERE s.token_hash=? AND s.revoked=0 AND s.expires_at>? AND d.revoked=0',
  )
    .bind(tokenHash, Date.now())
    .first<{ account_id: string; device_id: string }>()
  requireValue(session, 'session_expired_or_revoked', 401)
  const account = await env.DB.prepare(
    'SELECT id,status,wrapped_key,entitlement,period_end,grace_days,quota_bytes,used_bytes,keep_versions FROM accounts WHERE id=?',
  )
    .bind(session.account_id)
    .first<Account>()
  requireValue(
    account && account.status !== 'deleted' && account.status !== 'suspended',
    'account_unavailable',
    403,
  )
  return { account, device: session.device_id, tokenHash }
}

export async function login(
  request: Request,
  env: Env,
  identity: IdentityProvider,
): Promise<Response> {
  const body = await json(request)
  const subject = await identity.verify(label(body.proof, 4096))
  const device = id(body.deviceId)
  const name = label(body.deviceName, 80)
  const platform = label(body.platform, 40)
  const now = Date.now()
  await env.DB.prepare(
    'INSERT INTO accounts(id,subject,created_at) VALUES(?,?,?) ON CONFLICT(subject) DO NOTHING',
  )
    .bind(crypto.randomUUID(), subject, now)
    .run()
  const account = await env.DB.prepare(
    'SELECT id,status FROM accounts WHERE subject=?',
  )
    .bind(subject)
    .first<{ id: string; status: string }>()
  requireValue(account?.status === 'active', 'account_unavailable', 403)
  // A revoked device ID cannot silently re-register. The user must create a new device identity.
  await env.DB.prepare(
    'INSERT INTO devices(account_id,id,name,platform,created_at,last_seen) VALUES(?,?,?,?,?,?) ON CONFLICT(account_id,id) DO UPDATE SET last_seen=excluded.last_seen WHERE revoked=0',
  )
    .bind(account.id, device, name, platform, now, now)
    .run()
  const allowed = await env.DB.prepare(
    'SELECT id FROM devices WHERE account_id=? AND id=? AND revoked=0',
  )
    .bind(account.id, device)
    .first()
  requireValue(allowed, 'device_revoked', 403)
  const token = secret()
  const expires = now + 3_600_000
  // Reauthentication replaces this device's earlier sessions; no unbounded token growth.
  await env.DB.batch([
    env.DB.prepare(
      'DELETE FROM sessions WHERE account_id=? AND device_id=?',
    ).bind(account.id, device),
    env.DB.prepare(
      'INSERT INTO sessions(token_hash,account_id,device_id,expires_at) VALUES(?,?,?,?)',
    ).bind(await hash(token), account.id, device, expires),
  ])
  return reply({
    accountId: account.id,
    deviceId: device,
    token,
    expiresAt: expires,
  })
}

export async function applyEntitlement(
  env: Env,
  event: EntitlementEvent,
): Promise<void> {
  id(event.id)
  id(event.account)
  integer(event.version, 1, Number.MAX_SAFE_INTEGER)
  integer(event.periodEnd, 0, Number.MAX_SAFE_INTEGER)
  integer(event.quota, 0, 1_099_511_627_776)
  integer(event.graceDays, 1, 365)
  requireValue(
    ['free', 'active', 'cancelled', 'grace', 'expired', 'suspended'].includes(
      event.state,
    ),
  )
  await env.DB.batch([
    env.DB.prepare(
      'INSERT INTO entitlement_events(id,account_id,version,received_at) VALUES(?,?,?,?) ON CONFLICT(id) DO NOTHING',
    ).bind(event.id, event.account, event.version, Date.now()),
    env.DB.prepare(
      "UPDATE accounts SET entitlement=?,period_end=?,quota_bytes=?,grace_days=?,event_version=? WHERE id=? AND status='active' AND event_version<? AND EXISTS(SELECT 1 FROM entitlement_events WHERE id=? AND account_id=? AND version=?)",
    ).bind(
      event.state,
      event.periodEnd,
      event.quota,
      event.graceDays,
      event.version,
      event.account,
      event.version,
      event.id,
      event.account,
      event.version,
    ),
  ])
}
