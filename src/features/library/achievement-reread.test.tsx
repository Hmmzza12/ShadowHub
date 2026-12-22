import { renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AchievementDetails, AchievementItem } from '@/lib/achievement-ipc'
import {
  iconsMissing,
  useAchievementReread,
  useIconsArriving,
} from './achievement-reread'

const item = (over: Partial<AchievementItem> = {}): AchievementItem => ({
  id: 'a',
  name: 'A',
  description: null,
  hidden: false,
  state: 'locked',
  evidenceKind: 'official',
  userCorrected: false,
  unlockedAt: null,
  globalPercent: null,
  progressCurrent: null,
  progressTarget: null,
  iconPath: null,
  iconLockedPath: null,
  builtinIcon: null,
  grade: null,
  points: null,
  hardcoreUnlockedAt: null,
  badge: null,
  ...over,
})

const details = (
  items: AchievementItem[],
  providerId = 'steam-local-achievements',
): AchievementDetails => ({
  gameId: 'g',
  selectionMode: 'auto',
  mode: 'provider',
  steamAppId: null,
  inSteamLibrary: true,
  steamKey: false,
  canTick: false,
  providerBadge: null,
  canCorrect: false,
  otherTicks: [],
  customs: [],
  providerId,
  providerName: 'Steam (on this PC)',
  providerKind: 'official',
  providers: [
    {
      id: providerId,
      name: 'Steam (on this PC)',
      kind: 'official',
      availability: 'available',
      message: 'Available',
      cached: true,
    },
  ],
  sync: {
    state: 'completed',
    completeness: 'complete',
    errorCode: null,
    errorMessage: null,
    lastAttemptAt: Date.now() - 3_600_000,
    lastSuccessAt: Date.now() - 3_600_000,
  },
  total: items.length,
  unlocked: items.filter((i) => i.state === 'unlocked').length,
  completionPercent: 0,
  message: '',
  items,
})

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

it('a Steam game whose pictures are still arriving is looked at again every few seconds, then left alone', () => {
  const refetch = vi.fn()
  const waiting = details([item({ id: 'a' }), item({ id: 'b' })])
  const { rerender } = renderHook(
    ({ data }) => useIconsArriving(data, refetch),
    { initialProps: { data: waiting } },
  )
  vi.advanceTimersByTime(3_900)
  expect(refetch).not.toHaveBeenCalled()
  vi.advanceTimersByTime(200)
  expect(refetch).toHaveBeenCalledTimes(1)
  vi.advanceTimersByTime(8_000)
  expect(refetch).toHaveBeenCalledTimes(3)
  // Every achievement has the picture for its state: nothing more is asked.
  rerender({
    data: details([
      item({ id: 'a', iconLockedPath: 'images/a.png' }),
      item({ id: 'b', state: 'unlocked', iconPath: 'images/b.png' }),
    ]),
  })
  vi.advanceTimersByTime(60_000)
  expect(refetch).toHaveBeenCalledTimes(3)
})

it('stops after about three minutes and never looks for pictures a pack does not have', () => {
  const refetch = vi.fn()
  renderHook(() => useIconsArriving(details([item()]), refetch))
  vi.advanceTimersByTime(10 * 60_000)
  expect(refetch).toHaveBeenCalledTimes(45)
  const none = vi.fn()
  renderHook(() =>
    useIconsArriving(details([item()], 'local-achievements'), none),
  )
  vi.advanceTimersByTime(60_000)
  expect(none).not.toHaveBeenCalled()
  expect(iconsMissing(undefined)).toBe(false)
  expect(iconsMissing(details([]))).toBe(false)
})

it('a locked achievement without a grey picture counts the colour one', () => {
  expect(iconsMissing(details([item({ iconPath: 'images/a.png' })]))).toBe(
    false,
  )
})

it('a page on a Steam game reads again only when the last read is old', () => {
  const reread = vi.fn()
  renderHook(() => useAchievementReread('g', details([item()]), reread))
  expect(reread).toHaveBeenCalledTimes(1)
  const fresh = details([item()])
  fresh.sync!.lastAttemptAt = Date.now()
  const again = vi.fn()
  renderHook(() => useAchievementReread('g2', fresh, again))
  expect(again).not.toHaveBeenCalled()
})
