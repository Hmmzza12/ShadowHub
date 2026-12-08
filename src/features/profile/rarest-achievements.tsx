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
}: {
  items: RarestAchievement[]
  className?: string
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
              {item.gameTitle} · {percentText(item.percent)} of players
            </span>
          </span>
        </li>
      ))}
    </ul>
  )
}
