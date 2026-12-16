import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  access,
  DEFAULT_LIMITS,
  effectiveAccount,
  level,
  planLimits,
  type Grant,
} from '../src/entitlement.ts'
import type { Account, Env } from '../src/types.ts'

const day = 86_400_000
const now = 1_800_000_000_000
const limits = { cloud: DEFAULT_LIMITS.cloud, plus: DEFAULT_LIMITS.plus }

const free: Account = {
  id: 'account',
  status: 'active',
  wrapped_key: null,
  entitlement: 'free',
  period_end: 0,
  grace_days: 30,
  quota_bytes: 0,
  used_bytes: 0,
  keep_versions: 0,
  tier: 'free_account',
  device_limit: 0,
  history_days: 30,
  history_protect_before: 0,
  grant_until: 0,
  grant_quota_bytes: 0,
  grant_settled_at: 0,
}
const paid = (tier: 'cloud' | 'plus', endsIn: number): Account => ({
  ...free,
  entitlement: 'active',
  period_end: now + endsIn,
  tier,
  quota_bytes: limits[tier].quota,
  device_limit: limits[tier].devices,
  history_days: limits[tier].historyDays,
})
const grant = (plan: 'cloud' | 'plus', from: number, until: number): Grant => ({
  plan,
  starts_at: now + from,
  ends_at: now + until,
})
const at = (account: Account, grants: Grant[], offset = 0): Account =>
  effectiveAccount(account, grants, limits, now + offset)

test('with no grant the effective account is the paid account', () => {
  assert.equal(level(at(free, [])), 'free_account')
  const cloud = at(paid('cloud', 5 * day), [])
  assert.deepEqual(
    [level(cloud), cloud.granted, cloud.grant_ends_at],
    ['cloud', false, null],
  )
})

test('an active grant gives the granted plan and its limits to a free account', () => {
  const plus = at(free, [grant('plus', -day, 10 * day)])
  assert.deepEqual(
    [
      level(plus),
      access(plus, now),
      plus.granted,
      plus.quota_bytes,
      plus.device_limit,
      plus.history_days,
    ],
    ['plus', 'active', true, DEFAULT_LIMITS.plus.quota, 5, 365],
  )
  assert.equal(plus.grant_ends_at, now + 10 * day)
  // The raw columns of the stored account are not changed.
  assert.equal(free.tier, 'free_account')
})

test('a grant that has not started has no effect, and the start moment counts', () => {
  const future = [grant('plus', day, 10 * day)]
  assert.equal(level(at(free, future)), 'free_account')
  assert.equal(level(at(free, future, day)), 'plus')
})

test('expiry: full access to the end, then download-only grace, then gone', () => {
  const g = [grant('plus', -day, 10 * day)]
  const during = at(free, g, 10 * day - 1)
  assert.deepEqual(
    [access(during, now + 10 * day - 1), level(during)],
    ['active', 'plus'],
  )
  const grace = at(free, g, 10 * day + 1)
  assert.deepEqual(
    [access(grace, now + 10 * day + 1), level(grace), grace.granted],
    ['grace', 'plus', true],
  )
  const gone = at(free, g, 40 * day)
  assert.deepEqual([level(gone), gone.granted], ['free_account', false])
  assert.equal(access(gone, now + 40 * day), 'inactive')
})

test('a grant and a paid plan together: the better plan wins', () => {
  // Plus grant over a paid Cloud plan: Plus.
  assert.equal(
    level(at(paid('cloud', 5 * day), [grant('plus', -day, 3 * day)])),
    'plus',
  )
  // Cloud grant under a paid Plus plan: the paid plan stays, and nothing is granted.
  const keep = at(paid('plus', 5 * day), [grant('cloud', -day, 3 * day)])
  assert.deepEqual([level(keep), keep.granted], ['plus', false])
  // The same plan twice: the paid one is used.
  assert.equal(
    at(paid('plus', 5 * day), [grant('plus', -day, 90 * day)]).granted,
    false,
  )
  // When the paid period ends first, the grant carries on.
  const later = at(
    paid('cloud', 5 * day),
    [grant('cloud', -day, 90 * day)],
    6 * day,
  )
  assert.deepEqual([level(later), later.granted], ['cloud', true])
  // The longer of two grants of the same plan is shown.
  const two = at(free, [
    grant('plus', -day, 3 * day),
    grant('plus', -day, 9 * day),
  ])
  assert.equal(two.grant_ends_at, now + 9 * day)
})

test('a grant ending falls back to the paid plan, or to Free', () => {
  const ended = [grant('plus', -40 * day, -35 * day)]
  const backToPaid = at(paid('cloud', 5 * day), ended)
  assert.deepEqual(
    [
      level(backToPaid),
      backToPaid.granted,
      backToPaid.device_limit,
      backToPaid.history_days,
    ],
    ['cloud', false, 2, 30],
  )
  const backToFree = at(free, ended)
  assert.deepEqual(
    [level(backToFree), backToFree.granted],
    ['free_account', false],
  )
})

test('a grant in its grace never takes uploads away from an active paid plan', () => {
  const cloud = paid('cloud', 20 * day)
  const result = at(cloud, [grant('plus', -40 * day, -5 * day)])
  assert.deepEqual(
    [access(result, now), level(result), result.granted],
    ['active', 'cloud', false],
  )
  // With nothing else paid, the grace is download-only, like a cancelled Paddle plan.
  const alone = at(free, [grant('plus', -40 * day, -5 * day)])
  assert.deepEqual([access(alone, now), level(alone)], ['grace', 'plus'])
})

test('a grant cannot reopen an account that is not active', () => {
  const suspended: Account = { ...free, status: 'suspended' }
  assert.equal(
    access(at(suspended, [grant('plus', -day, day)]), now),
    'inactive',
  )
})

test('granted plans take their limits from the PADDLE_* values, with the defaults when unset', () => {
  const env = {
    PADDLE_PLUS_DEVICE_LIMIT: '7',
    PADDLE_PLUS_HISTORY_DAYS: 'oops',
    PADDLE_CLOUD_QUOTA_BYTES: '1000',
  } as unknown as Env
  assert.deepEqual(planLimits(env, 'plus'), {
    ...DEFAULT_LIMITS.plus,
    devices: 7,
  })
  assert.deepEqual(planLimits(env, 'cloud'), {
    ...DEFAULT_LIMITS.cloud,
    quota: 1000,
  })
  assert.deepEqual(planLimits({} as Env, 'cloud'), DEFAULT_LIMITS.cloud)
  assert.deepEqual(DEFAULT_LIMITS.cloud, {
    quota: 10 * 1024 ** 3,
    devices: 2,
    historyDays: 30,
  })
  assert.deepEqual(DEFAULT_LIMITS.plus, {
    quota: 25 * 1024 ** 3,
    devices: 5,
    historyDays: 365,
  })
})
