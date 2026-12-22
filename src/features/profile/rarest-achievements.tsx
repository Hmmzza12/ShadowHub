import { AchievementIcon } from '@/features/library/achievement-icon'
import type { RarestAchievement } from '@/lib/profile-ipc'
import { percentText } from './profile-format'
import './profile.css'

/**
 * The three rarest achievements the person has unlocked, from the real figures: the picture, the name,
 * the game and the share of players. Nothing when there are none (the card is not drawn).
 */
export function RarestAchievements({
  items,
  className = 'sh-rarest',
  detailed = false,
}: {
  items: RarestAchievement[]
  className?: string
  /** The desktop page's rows: the source's tag and the share of players at the end. */
  detailed?: boolean
}) {
  if (items.length === 0) return null
  return (
    <ul className={className} aria-label="Rarest achievements">
      {items.map((item) => (
        <li key={`${item.gameId}-${item.name}`}>
          <AchievementIcon path={item.iconPath} className="sh-rarest__icon" />
          <span className="sh-rarest__text">
            <b>{item.name}</b>
            <span>
              {item.gameTitle}
              {detailed ? '' : ` · ${percentText(item.percent)} of players`}
            </span>
          </span>
          {detailed ? (
            <>
              {item.source ? (
                <span className="ach-tag ach-tag--plain ach-tag--source">
                  {item.source}
                </span>
              ) : null}
              <b className="sh-rarest__percent" title="Players who have it">
                {percentText(item.percent)}
              </b>
            </>
          ) : null}
        </li>
      ))}
    </ul>
  )
}
