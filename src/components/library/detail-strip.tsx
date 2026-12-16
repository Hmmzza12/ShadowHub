import { Icon } from '@/components/icons'
import { formatPlaytime } from '@/components/library/game-text'
import type { LibraryItem } from '@/lib/ipc'

/**
 * D68 (I9): the slim strip under a cover in the Detailed library. It never sits over the art or the
 * logo. It says the time played, or "Not played yet", and, only when something was unlocked, the
 * achievements as unlocked / total with one thin bar. Zeros are left out (no 0 / 47, no 0 %) and the
 * percentage is never written next to the bar.
 */
export function DetailStrip({
  item,
  className = 'sh-strip',
}: {
  item: Pick<
    LibraryItem,
    'playedMs' | 'achievementTotal' | 'achievementUnlocked'
  > &
    Partial<Pick<LibraryItem, 'achievementSource'>>
  className?: string
}) {
  const total = item.achievementTotal ?? 0
  const unlocked = item.achievementUnlocked ?? 0
  const showAchievements = total > 0 && unlocked > 0
  // Ticked by the person (Round 3A): counted, but marked so they never read as official unlocks.
  const byHand = byHandLabel(item.achievementSource)
  return (
    <div className={className} data-detail-strip>
      <div className={`${className}__row`}>
        <span>
          {item.playedMs ? formatPlaytime(item.playedMs) : 'Not played yet'}
        </span>
        {showAchievements ? (
          <span className={`${className}__ach`}>
            <Icon name="trophy" size={12} />
            {unlocked} / {total}
            {byHand ? (
              <span
                className={`${className}__hand`}
                title={`${byHand} achievements`}
              >
                {byHand}
              </span>
            ) : null}
          </span>
        ) : null}
      </div>
      {showAchievements ? (
        <div
          className={`${className}__bar`}
          role="meter"
          aria-label="Achievements unlocked"
          aria-valuemin={0}
          aria-valuemax={total}
          aria-valuenow={unlocked}
        >
          <i style={{ width: `${Math.min(100, (unlocked / total) * 100)}%` }} />
        </div>
      ) : null}
    </div>
  )
}

/** "Manual" or "Custom" for achievements the person ticks, else nothing. */
function byHandLabel(source: LibraryItem['achievementSource']) {
  return source === 'manual' ? 'Manual' : source === 'custom' ? 'Custom' : null
}
