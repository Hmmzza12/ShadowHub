import { hash, requireValue } from '../http.ts'
import type { Actor, Env, IdentityProvider, IdentitySubject } from '../types.ts'
import { productionIdentity } from './supabase.ts'

export function identityKey(identity: IdentitySubject): string {
  return identity.provider === 'development'
    ? `development:${identity.subject}`
    : JSON.stringify([identity.provider, identity.issuer, identity.subject])
}
export async function pinIdentity(
  env: Env,
  identity: IdentitySubject,
): Promise<void> {
  if (identity.provider === 'development') return
  await env.DB.prepare(
    'INSERT INTO identity_configuration(singleton,provider,issuer,environment) VALUES(1,?,?,?) ON CONFLICT(singleton) DO NOTHING',
  )
    .bind(identity.provider, identity.issuer, env.CLOUD_ENVIRONMENT ?? '')
    .run()
  const row = await env.DB.prepare(
    'SELECT provider,issuer,environment FROM identity_configuration WHERE singleton=1',
  ).first<{ provider: string; issuer: string; environment: string }>()
  requireValue(
    row?.provider === identity.provider &&
      row.issuer === identity.issuer &&
      row.environment === env.CLOUD_ENVIRONMENT,
    'identity_environment_mismatch',
    503,
  )
}
export async function limitIdentity(
  env: Env,
  key: string,
  maximum: number,
  code = 'identity_rate_limited',
): Promise<void> {
  const start = Math.floor(Date.now() / 900_000) * 900_000
  const row = await env.DB.prepare(
    'INSERT INTO identity_limits(key_hash,window_start,attempts) VALUES(?,?,1) ON CONFLICT(key_hash) DO UPDATE SET window_start=excluded.window_start,attempts=CASE WHEN window_start=excluded.window_start THEN attempts+1 ELSE 1 END RETURNING attempts',
  )
    .bind(await hash(key), start)
    .first<{ attempts: number }>()
  requireValue(row && row.attempts <= maximum, code, 429)
}
export async function audit(
  env: Env,
  account: string,
  event: string,
): Promise<void> {
  await env.DB.prepare(
    'INSERT INTO identity_audit(id,account_id,event,created_at) VALUES(?,?,?,?)',
  )
    .bind(crypto.randomUUID(), account, event, Date.now())
    .run()
}
export async function enforceIdentity(
  env: Env,
  account: string,
  identity: IdentitySubject,
): Promise<void> {
  const row = await env.DB.prepare(
    'SELECT provider,issuer,subject,mfa_required,auth_not_before FROM account_identities WHERE account_id=?',
  )
    .bind(account)
    .first<{
      provider: string
      issuer: string
      subject: string
      mfa_required: number
      auth_not_before: number
    }>()
  requireValue(
    row &&
      row.provider === identity.provider &&
      row.issuer === identity.issuer &&
      row.subject === identity.subject,
    'identity_account_mismatch',
    403,
  )
  requireValue(
    identity.emailVerified && identity.expiresAt > Date.now(),
    'identity_invalid',
    401,
  )
  requireValue(
    !(identity.mfaEnrolled || row.mfa_required) ||
      identity.assurance === 'aal2',
    'identity_mfa_required',
    403,
  )
  const revoked = await env.DB.prepare(
    'SELECT 1 FROM identity_revocations WHERE account_id=? AND provider_session=?',
  )
    .bind(account, identity.sessionId)
    .first()
  requireValue(
    !revoked && identity.authenticatedAt > row.auth_not_before,
    'identity_session_revoked',
    401,
  )
}
export async function requireRecent(
  request: Request,
  env: Env,
  actor: Actor,
  provider?: IdentityProvider,
): Promise<IdentitySubject | null> {
  const owned = await env.DB.prepare(
    'SELECT account_id FROM account_identities WHERE account_id=?',
  )
    .bind(actor.account.id)
    .first()
  if (!owned) return null // Only the separate dev entrypoint can create legacy fixture sessions.
  await limitIdentity(env, `security:${actor.account.id}`, 30)
  const proof = request.headers.get('x-identity-proof')
  requireValue(
    proof && proof.length <= 16_384,
    'identity_reauthentication_required',
    403,
  )
  const identity = await (provider ?? productionIdentity(env)).verify(proof)
  await enforceIdentity(env, actor.account.id, identity)
  requireValue(
    identity.authenticatedAt >= Date.now() - 300_000,
    'identity_reauthentication_required',
    403,
  )
  return identity
}
export async function revokeCurrent(env: Env, actor: Actor): Promise<void> {
  await env.DB.batch([
    env.DB.prepare(
      'INSERT INTO identity_revocations(account_id,provider_session,created_at) SELECT account_id,provider_session,? FROM sessions WHERE token_hash=? AND provider_session IS NOT NULL ON CONFLICT DO NOTHING',
    ).bind(Date.now(), actor.tokenHash),
    env.DB.prepare(
      'UPDATE sessions SET revoked=1 WHERE token_hash=? OR (account_id=? AND provider_session IN(SELECT provider_session FROM identity_revocations WHERE account_id=?))',
    ).bind(actor.tokenHash, actor.account.id, actor.account.id),
    // A signed-out PC never reuses its device ID, so it stops counting toward
    // the plan's PC limit at once instead of after 30 days.
    env.DB.prepare(
      'UPDATE devices SET revoked=1 WHERE account_id=? AND id=?',
    ).bind(actor.account.id, actor.device),
  ])
  await audit(env, actor.account.id, 'logout')
}
// revokeDevice: the calling PC is about to forget its account binding (Log out
// all devices). A password change keeps the binding, so it leaves the device.
export async function revokeAll(
  env: Env,
  actor: Actor,
  revokeDevice = false,
): Promise<void> {
  await env.DB.batch([
    ...(revokeDevice
      ? [
          env.DB.prepare(
            'UPDATE devices SET revoked=1 WHERE account_id=? AND id=?',
          ).bind(actor.account.id, actor.device),
        ]
      : []),
    env.DB.prepare(
      'INSERT INTO identity_revocations(account_id,provider_session,created_at) SELECT account_id,provider_session,? FROM identity_device_sessions WHERE account_id=? ON CONFLICT DO NOTHING',
    ).bind(Date.now(), actor.account.id),
    env.DB.prepare(
      'UPDATE account_identities SET auth_not_before=? WHERE account_id=?',
      // Cover allowed provider clock skew, including sessions not yet exchanged.
      // A fresh sign-in may need to wait up to 30 seconds after global logout.
    ).bind(Date.now() + 30_000, actor.account.id),
    env.DB.prepare('UPDATE sessions SET revoked=1 WHERE account_id=?').bind(
      actor.account.id,
    ),
  ])
  await audit(env, actor.account.id, 'logout_all')
}
export async function revokeDevice(
  env: Env,
  actor: Actor,
  device: string,
): Promise<void> {
  await env.DB.batch([
    env.DB.prepare(
      'INSERT INTO identity_revocations(account_id,provider_session,created_at) SELECT account_id,provider_session,? FROM identity_device_sessions WHERE account_id=? AND device_id=? ON CONFLICT DO NOTHING',
    ).bind(Date.now(), actor.account.id, device),
    env.DB.prepare(
      'UPDATE devices SET revoked=1 WHERE account_id=? AND id=?',
    ).bind(actor.account.id, device),
    env.DB.prepare(
      'UPDATE sessions SET revoked=1 WHERE account_id=? AND device_id=?',
    ).bind(actor.account.id, device),
  ])
  await audit(env, actor.account.id, 'device_revoke')
}
