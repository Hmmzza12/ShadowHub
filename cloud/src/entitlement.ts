import type { Account, Env } from './types.ts'

// The effective account: the one place that decides what plan an account has. It is the better of the paid
// plan (projected from Paddle or a fixture onto the account row) and any granted plan (account_grants).
// `authenticate()` returns it as `actor.account`, so every check (uploads, downloads, PC limit, history window,
// quota, pins, restore at a date, library sync, /v1/account) reads this and never the raw tier columns.
// Raw columns are read only here, by the Paddle projection and reconcile (Paddle's own state), and by the
// database triggers, which follow the `grant_*` columns this module keeps in step with the effective account.

// The account row as `authenticate()` and the maintenance pass load it.
export const ACCOUNT_COLUMNS =
  'id,status,wrapped_key,entitlement,period_end,grace_days,quota_bytes,used_bytes,keep_versions,tier,device_limit,history_days,history_protect_before,grant_until,grant_quota_bytes,grant_settled_at'

const DAY = 86_400_000
const GIB = 1_073_741_824

export type Tier = 'cloud' | 'plus'
export interface PlanLimits {
  quota: number
  devices: number
  historyDays: number
}
export interface Grant {
  plan: Tier
  starts_at: number
  ends_at: number
}

// What a plan includes when its PADDLE_* value is not set (docs/paddle-billing.md).
export const DEFAULT_LIMITS: Record<Tier, PlanLimits> = {
  cloud: { quota: 10 * GIB, devices: 2, historyDays: 30 },
  plus: { quota: 25 * GIB, devices: 5, historyDays: 365 },
}

function setting(
  value: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  const n = Number(value)
  return value !== undefined &&
    value !== '' &&
    Number.isSafeInteger(n) &&
    n >= min &&
    n <= max
    ? n
    : fallback
}

/** The limits of a plan, the same values the paid plan gets from Paddle's configuration. */
export function planLimits(env: Env, tier: Tier): PlanLimits {
  const fallback = DEFAULT_LIMITS[tier]
  return tier === 'plus'
    ? {
        quota: setting(
          env.PADDLE_PLUS_QUOTA_BYTES,
          fallback.quota,
          1,
          1_099_511_627_776,
        ),
        devices: setting(
          env.PADDLE_PLUS_DEVICE_LIMIT,
          fallback.devices,
          1,
          100,
        ),
        historyDays: setting(
          env.PADDLE_PLUS_HISTORY_DAYS,
          fallback.historyDays,
          1,
          3660,
        ),
      }
    : {
        quota: setting(
          env.PADDLE_CLOUD_QUOTA_BYTES,
          fallback.quota,
          1,
          1_099_511_627_776,
        ),
        devices: setting(
          env.PADDLE_CLOUD_DEVICE_LIMIT,
          fallback.devices,
          1,
          100,
        ),
        historyDays: setting(
          env.PADDLE_CLOUD_HISTORY_DAYS,
          fallback.historyDays,
          1,
          3660,
        ),
      }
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

// Entitlement level: the paid tier while access lasts (download-only in grace),
// otherwise a free account. "none" (not signed in) exists only on the desktop.
export function level(
  account: Account,
  now = Date.now(),
): 'free_account' | 'cloud' | 'plus' {
  return access(account, now) === 'inactive' ? 'free_account' : account.tier
}

const RANK = { free_account: 0, cloud: 1, plus: 2 } as const

// Higher is better. Full access always beats download-only grace (a grant in its grace must never take away
// the uploads of a paid plan that is active), then the higher tier wins.
function score(account: Account, now: number): number {
  const state = access(account, now)
  return state === 'inactive'
    ? 0
    : (state === 'active' ? 10 : 0) + RANK[account.tier]
}

/**
 * The account as it is right now: the better of the paid plan and every granted plan. A grant behaves like a
 * paid period: full access until it ends, then the account's download-only grace, then it is gone and the
 * paid plan (or Free) applies again. Nothing here touches the database.
 */
export function effectiveAccount(
  account: Account,
  grants: readonly Grant[],
  limits: Record<Tier, PlanLimits>,
  now = Date.now(),
): Account {
  let best: Account = { ...account, granted: false, grant_ends_at: null }
  let bestScore = score(best, now)
  for (const grant of grants) {
    if (
      now < grant.starts_at ||
      now >= grant.ends_at + account.grace_days * DAY
    )
      continue
    const l = limits[grant.plan]
    const candidate: Account = {
      ...account,
      entitlement: 'active',
      period_end: grant.ends_at,
      tier: grant.plan,
      quota_bytes: l.quota,
      device_limit: l.devices,
      history_days: l.historyDays,
      granted: true,
      grant_ends_at: grant.ends_at,
    }
    const s = score(candidate, now)
    if (
      s > bestScore ||
      (s === bestScore &&
        best.granted &&
        grant.ends_at > (best.grant_ends_at ?? 0))
    ) {
      best = candidate
      bestScore = s
    }
  }
  return best
}

/**
 * Loads the grants of an account and returns its effective account. Two things also happen here, because
 * this is what every request and the daily maintenance pass through:
 * - the `grant_*` columns that the database triggers read follow the effective account;
 * - when a grant has fully ended (its grace too) and the plan that applies now has a shorter history window,
 *   snapshots made so far are protected from pruning until the person trims, exactly as for a Paddle
 *   downgrade (`history_protect_before`). Nothing is deleted without that explicit trim.
 */
export async function loadEffectiveAccount(
  env: Env,
  raw: Account,
  now = Date.now(),
): Promise<Account> {
  const graceMs = raw.grace_days * DAY
  const grants = (
    await env.DB.prepare(
      'SELECT plan,starts_at,ends_at FROM account_grants WHERE account_id=? AND ends_at+?>?',
    )
      .bind(raw.id, graceMs, raw.grant_settled_at)
      .all<Grant>()
  ).results
  const limits = {
    cloud: planLimits(env, 'cloud'),
    plus: planLimits(env, 'plus'),
  }
  const account = effectiveAccount(raw, grants, limits, now)
  const over = grants.filter((g) => g.ends_at + graceMs <= now)
  if (over.length) {
    const settled = Math.max(...over.map((g) => g.ends_at + graceMs))
    const longest = Math.max(...over.map((g) => limits[g.plan].historyDays))
    const protect = longest > account.history_days
    await env.DB.prepare(
      'UPDATE accounts SET grant_settled_at=?,history_protect_before=CASE WHEN ? THEN MAX(history_protect_before,?) ELSE history_protect_before END WHERE id=? AND grant_settled_at<?',
    )
      .bind(settled, Number(protect), now, raw.id, settled)
      .run()
    account.grant_settled_at = settled
    if (protect)
      account.history_protect_before = Math.max(
        account.history_protect_before,
        now,
      )
  }
  const active = account.granted === true && now < account.period_end
  const until = active ? account.period_end : 0
  const quota = active ? account.quota_bytes : 0
  if (raw.grant_until !== until || raw.grant_quota_bytes !== quota) {
    await env.DB.prepare(
      'UPDATE accounts SET grant_until=?,grant_quota_bytes=? WHERE id=?',
    )
      .bind(until, quota, raw.id)
      .run()
    account.grant_until = until
    account.grant_quota_bytes = quota
  }
  return account
}

/** The account as the desktop sees it: no internal columns. */
export function publicAccount(account: Account): Record<string, unknown> {
  const visible: Record<string, unknown> = { ...account }
  delete visible.grant_until
  delete visible.grant_quota_bytes
  delete visible.grant_settled_at
  return visible
}
