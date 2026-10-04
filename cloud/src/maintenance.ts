import { objectKey } from './api.ts'
import type { Env } from './types.ts'
import { deleteProviderIdentities } from './identity/deletion.ts'

// Every step is retryable. Tombstones stay after deletion so a later sweep also
// catches objects from a put that outlived its request/authorization lease.
export async function maintain(env: Env): Promise<void> {
  const now = Date.now()
  await env.DB.prepare('DELETE FROM identity_limits WHERE window_start<?')
    .bind(now - 86_400_000)
    .run()
  await env.DB.prepare('DELETE FROM identity_audit WHERE created_at<?')
    .bind(now - 90 * 86_400_000)
    .run()
  await env.DB.prepare('DELETE FROM grants WHERE expires_at<?').bind(now).run()
  await env.DB.prepare('DELETE FROM sessions WHERE expires_at<?')
    .bind(now)
    .run()
  await env.DB.prepare(
    "UPDATE accounts SET status='deleting',delete_after=? WHERE status='active' AND entitlement NOT IN ('free','suspended') AND period_end+grace_days*86400000<=? AND NOT EXISTS(SELECT 1 FROM billing_accounts b JOIN billing_subscriptions s ON s.id=b.current_subscription_id WHERE b.account_id=accounts.id AND (s.status NOT IN ('canceled','past_due','paused') OR s.updated_at<unixepoch()*1000-900000)) AND NOT EXISTS(SELECT 1 FROM billing_checkouts c WHERE c.account_id=accounts.id AND c.state IN ('creating','open','uncertain'))",
  )
    .bind(now, now)
    .run()
  const accounts = (
    await env.DB.prepare(
      'SELECT id,status,keep_versions,sweep_cursor FROM accounts ORDER BY maintenance_at,id LIMIT 50',
    ).all<{
      id: string
      status: string
      keep_versions: number
      sweep_cursor: string | null
    }>()
  ).results
  for (const account of accounts) {
    if (account.status === 'deleting' || account.status === 'deleted') {
      await env.DB.batch([
        env.DB.prepare(
          "UPDATE snapshots SET state='deleted' WHERE account_id=?",
        ).bind(account.id),
        env.DB.prepare('DELETE FROM snapshot_objects WHERE account_id=?').bind(
          account.id,
        ),
        env.DB.prepare('UPDATE profiles SET head=NULL WHERE account_id=?').bind(
          account.id,
        ),
        env.DB.prepare(
          "UPDATE objects SET state='deleting' WHERE account_id=?",
        ).bind(account.id),
      ])
      const listed = await env.OBJECTS.list({
        prefix: `accounts/${account.id}/objects/`,
        limit: 1000,
      })
      if (listed.objects.length)
        await env.OBJECTS.delete(listed.objects.map((x) => x.key))
      // Metadata removal only after acknowledged storage deletion.
      for (const row of listed.objects) {
        await env.DB.prepare(
          "DELETE FROM objects WHERE account_id=? AND id=? AND state='deleting'",
        )
          .bind(account.id, row.key.split('/').at(-1))
          .run()
      }
      if (!listed.truncated) {
        // Includes reservations which never reached R2. Future late puts are swept.
        await env.DB.prepare(
          "DELETE FROM objects WHERE account_id=? AND state='deleting'",
        )
          .bind(account.id)
          .run()
        await env.DB.batch([
          env.DB.prepare('DELETE FROM snapshots WHERE account_id=?').bind(
            account.id,
          ),
          env.DB.prepare('DELETE FROM profiles WHERE account_id=?').bind(
            account.id,
          ),
          env.DB.prepare('DELETE FROM sessions WHERE account_id=?').bind(
            account.id,
          ),
          env.DB.prepare('DELETE FROM devices WHERE account_id=?').bind(
            account.id,
          ),
          env.DB.prepare(
            "UPDATE accounts SET status='deleted',wrapped_key=NULL WHERE id=? AND status='deleting'",
          ).bind(account.id),
        ])
      }
    } else if (account.status === 'active') {
      await env.DB.batch([
        env.DB.prepare(
          "UPDATE snapshots SET state='deleting' WHERE account_id=? AND state='ready' AND preserved=0 AND id NOT IN(SELECT head FROM profiles WHERE account_id=? AND head IS NOT NULL) AND id IN(SELECT id FROM (SELECT id,row_number() OVER(PARTITION BY profile_id ORDER BY created_at DESC,id DESC) AS rank FROM snapshots WHERE account_id=? AND state='ready') WHERE rank>?)",
        ).bind(account.id, account.id, account.id, account.keep_versions),
        env.DB.prepare(
          "DELETE FROM snapshot_objects WHERE account_id=? AND snapshot_id IN(SELECT id FROM snapshots WHERE account_id=? AND state='deleting')",
        ).bind(account.id, account.id),
        env.DB.prepare(
          "UPDATE snapshots SET state='deleted' WHERE account_id=? AND state='deleting'",
        ).bind(account.id),
        env.DB.prepare(
          "UPDATE objects SET state='deleting' WHERE account_id=? AND lease_until<? AND NOT EXISTS(SELECT 1 FROM snapshot_objects so WHERE so.account_id=objects.account_id AND so.object_id=objects.id)",
        ).bind(account.id, now),
      ])
      const garbage = (
        await env.DB.prepare(
          "SELECT id FROM objects WHERE account_id=? AND state='deleting' LIMIT 100",
        )
          .bind(account.id)
          .all<{ id: string }>()
      ).results
      for (const row of garbage) {
        await env.OBJECTS.delete(objectKey(account.id, row.id))
        await env.DB.prepare(
          "DELETE FROM objects WHERE account_id=? AND id=? AND state='deleting'",
        )
          .bind(account.id, row.id)
          .run()
      }
      // Reconcile storage orphans after crashes between a put and SQL publication.
      // A cursor bounds work without starving later pages of a large account.
      const listed = await env.OBJECTS.list({
        prefix: `accounts/${account.id}/objects/`,
        limit: 100,
        ...(account.sweep_cursor ? { cursor: account.sweep_cursor } : {}),
      })
      for (const stored of listed.objects) {
        const row = await env.DB.prepare(
          'SELECT id FROM objects WHERE account_id=? AND id=?',
        )
          .bind(account.id, stored.key.split('/').at(-1))
          .first()
        if (!row) await env.OBJECTS.delete(stored.key)
      }
      await env.DB.prepare('UPDATE accounts SET sweep_cursor=? WHERE id=?')
        .bind(listed.truncated ? listed.cursor : null, account.id)
        .run()
    }
    await env.DB.prepare('UPDATE accounts SET maintenance_at=? WHERE id=?')
      .bind(now, account.id)
      .run()
  }
  await deleteProviderIdentities(env)
}
