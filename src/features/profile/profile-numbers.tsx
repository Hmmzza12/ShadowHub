import { hoursText } from '@/lib/stats-ipc'
import type { ProfileStats } from '@/lib/profile-ipc'
import './profile.css'

/** The numbers under a profile: real figures only, the ones the Stats page and the library already show. */
export function ProfileNumbers({
  stats,
  className = 'sh-numbers',
}: {
  stats: ProfileStats
  className?: string
}) {
  const items: [string, string, string?][] = [
    ['Hours played', hoursText(stats.hoursMs)],
    ['Games', stats.games.toLocaleString()],
    ['Completed', stats.completed.toLocaleString()],
    [
      'Achievements unlocked',
      stats.achievementsUnlocked.toLocaleString(),
      stats.achievementsByHand > 0
        ? `${stats.achievementsByHand.toLocaleString()} ticked by you`
        : undefined,
    ],
  ]
  return (
    <ul className={className} aria-label="Your numbers">
      {items.map(([label, value, note]) => (
        <li key={label}>
          <b>{label}</b>
          <span>{value}</span>
          {note ? <small>{note}</small> : null}
        </li>
      ))}
    </ul>
  )
}
