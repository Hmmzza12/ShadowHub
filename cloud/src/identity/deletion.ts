import { requireValue } from '../http.ts'
import type { Env } from '../types.ts'
import { audit } from './security.ts'
import { authConfig, type Fetcher } from './supabase.ts'

export function deletionConfigured(env: Env): void {
  authConfig(env)
  requireValue(
    /^sb_secret_[A-Za-z0-9_-]{10,200}$/.test(env.SUPABASE_SECRET_KEY ?? ''),
    'identity_deletion_not_configured',
    503,
  )
}
// Only explicit deletion creates these jobs. Subscription expiry never deletes identity.
export async function deleteProviderIdentities(
  env: Env,
  fetcher: Fetcher = fetch,
): Promise<void> {
  const jobs = (
    await env.DB.prepare(
      "SELECT d.account_id,d.attempts,i.provider,i.issuer,i.subject FROM identity_deletions d JOIN accounts a ON a.id=d.account_id JOIN account_identities i ON i.account_id=a.id WHERE d.state='pending' AND d.retry_at<=? AND a.status='deleted' ORDER BY d.retry_at,d.account_id LIMIT 10",
    )
      .bind(Date.now())
      .all<{
        account_id: string
        attempts: number
        provider: string
        issuer: string
        subject: string
      }>()
  ).results
  for (const job of jobs) {
    try {
      deletionConfigured(env)
      const config = authConfig(env)
      requireValue(
        job.provider === 'supabase' &&
          job.issuer === config.issuer &&
          /^[0-9a-f-]{36}$/.test(job.subject),
        'identity_environment_mismatch',
        503,
      )
      const response = await fetcher(
        `${config.issuer}/admin/users/${job.subject}`,
        {
          method: 'DELETE',
          redirect: 'manual',
          signal: AbortSignal.timeout(5000),
          headers: {
            apikey: env.SUPABASE_SECRET_KEY!,
            authorization: `Bearer ${env.SUPABASE_SECRET_KEY!}`,
          },
        },
      )
      await response.body?.cancel()
      requireValue(
        response.ok || response.status === 404,
        'identity_unavailable',
        503,
      )
      await env.DB.batch([
        env.DB.prepare(
          "UPDATE identity_deletions SET state='complete' WHERE account_id=?",
        ).bind(job.account_id),
        env.DB.prepare(
          "UPDATE account_identities SET email=NULL,display_name=NULL,methods='[]' WHERE account_id=?",
        ).bind(job.account_id),
      ])
      await audit(env, job.account_id, 'identity_deleted')
    } catch {
      // Retain the durable tombstone and retry; never log provider payload/credentials.
      await env.DB.prepare(
        'UPDATE identity_deletions SET attempts=attempts+1,retry_at=? WHERE account_id=?',
      )
        .bind(
          Date.now() +
            Math.min(86_400_000, 60_000 * 2 ** Math.min(job.attempts, 11)),
          job.account_id,
        )
        .run()
    }
  }
}
