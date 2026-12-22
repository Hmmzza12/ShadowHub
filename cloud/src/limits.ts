import { hash, requireValue } from './http.ts'
import type { Env } from './types.ts'

/** Counts one attempt for this key in the current 15 minutes, and refuses past the maximum. */
export async function limitIdentity(
  env: Pick<Env, 'DB'>,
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
