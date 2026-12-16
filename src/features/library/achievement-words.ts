import type { AchievementItem } from '@/lib/achievement-ipc'
import { formatPercent } from './achievement-model'

/** "3 Nov 2026", in the PC's language. */
export function shortDate(at: number) {
  return new Date(at).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  })
}

/** "4.1% of players", or that it is not known. */
export function rarityWords(item: Pick<AchievementItem, 'globalPercent'>) {
  return item.globalPercent === null
    ? 'Not known'
    : `${formatPercent(item.globalPercent)} of players`
}

/** When it was unlocked, or that it is not. */
export function unlockWords(
  item: Pick<AchievementItem, 'state' | 'unlockedAt'>,
) {
  return item.state !== 'unlocked'
    ? 'Not yet'
    : item.unlockedAt
      ? shortDate(item.unlockedAt)
      : 'Yes, the date is not known'
}
