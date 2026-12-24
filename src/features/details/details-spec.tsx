import type { CSSProperties, ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { CountUp } from '@/features/motion/count-up'
import { formatPlaytime } from '@/components/library/game-text'
import { achievementIpc } from '@/lib/achievement-ipc'
import { playIpc, type LibraryItem } from '@/lib/ipc'
import { saveIpc } from '@/lib/save-ipc'
import { formatBytes, usePlaytime, type GameFacts } from './details-data'

const DAY = 86_400_000

/** The locked, visible achievement most players have: the likely next one (OB2). */
function useNextAchievement(gameId: string, enabled: boolean) {
  const details = useQuery({
    queryKey: ['achievements', 'details', gameId],
    queryFn: () => achievementIpc.details(gameId),
    enabled,
    retry: false,
  })
  return (details.data?.items ?? [])
    .filter(
      (a) => a.state !== 'unlocked' && !a.hidden && a.globalPercent !== null,
    )
    .sort((a, b) => b.globalPercent! - a.globalPercent!)[0]
}

/** OB2: big numbers under the hero. A value SHADOW HUB cannot know is left out, not guessed. */
export function SpecStrip({
  game,
  facts,
}: {
  game: LibraryItem
  facts: GameFacts
}) {
  const time = usePlaytime(game.id)
  const saves = useQuery({
    queryKey: ['saves', game.id],
    queryFn: () => saveIpc.view(game.id),
    retry: false,
  })
  const rank = useQuery({
    queryKey: ['playtime', 'rank', game.id],
    queryFn: () => playIpc.playtimeRank(game.id),
    enabled: !!game.playedMs,
    retry: false,
  })
  const next = useNextAchievement(game.id, !!game.achievementTotal)
  const sessions = time.data?.sessions.length ?? 0
  const total = game.achievementTotal ?? 0
  const unlocked = game.achievementUnlocked ?? 0
  const main = facts.completion?.mainMinutes
  const copies = (saves.data?.profiles ?? []).flatMap((p) =>
    p.history.filter((s) => s.state !== 'pruned'),
  )
  const bytes = (saves.data?.profiles ?? []).reduce(
    (sum, p) => sum + p.bytes,
    0,
  )
  // D66 (7): the headline numbers count up once when the page opens (the words under them do not move).
  const cells: [string, ReactNode, string][] = []
  if (game.playedMs)
    cells.push([
      'PLAY TIME',
      <CountUp key="time" value={game.playedMs} format={formatPlaytime} />,
      rank.data
        ? rank.data.rank === 1
          ? 'Your most played game'
          : `#${rank.data.rank} most played in your library`
        : `${sessions} ${sessions === 1 ? 'session' : 'sessions'} on this PC`,
    ])
  if (total)
    cells.push([
      'ACHIEVEMENTS',
      <CountUp
        key="achievements"
        value={unlocked}
        index={1}
        format={(shown) => `${shown} / ${total}`}
      />,
      next
        ? `Next: ${next.name} · ${formatPercent(next.globalPercent!)} of players`
        : `${Math.round((unlocked / total) * 100)}% unlocked`,
    ])
  if (main)
    cells.push([
      'TIME TO BEAT',
      formatPlaytime(main * 60_000),
      `Main story · ${facts.completion!.source}`,
    ])
  if (saves.data?.profiles.length)
    cells.push([
      'SAVES',
      <CountUp key="saves" value={copies.length} index={2} />,
      `${copies.length === 1 ? 'copy' : 'copies'} · ${formatBytes(bytes)}`,
    ])
  if (!cells.length) return null
  return (
    <dl
      className="sh-spec"
      aria-label="Key numbers"
      style={{ '--cells': cells.length } as CSSProperties}
    >
      {cells.map(([key, value, note]) => (
        <div key={key} className="sh-spec__cell">
          <dt className="sh-spec__k">{key}</dt>
          <dd className="sh-spec__v">{value}</dd>
          <dd className="sh-spec__n">{note}</dd>
        </div>
      ))}
    </dl>
  )
}

function formatPercent(value: number) {
  return `${value < 10 ? value.toFixed(1) : Math.round(value)}%`
}

/** OB2: "Installed · D: · 48 GB" when the size is known. */
export function InstalledChip({ gameId }: { gameId: string }) {
  const size = useQuery({
    queryKey: ['install-size', gameId],
    queryFn: () => playIpc.installSize(gameId),
    staleTime: 5 * 60_000,
    retry: false,
  })
  if (!size.data) return null
  return (
    <span className="sh-pill-chip">
      Installed{size.data.drive ? ` · ${size.data.drive}` : ''} ·{' '}
      {formatBytes(size.data.bytes)}
    </span>
  )
}

/** OB2: "Your sessions · last 30 days", one bar per day from the recorded sessions. */
export function SessionsChart({ gameId }: { gameId: string }) {
  const time = usePlaytime(gameId)
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const start = today.getTime() - 29 * DAY
  const days = Array.from({ length: 30 }, () => 0)
  let count = 0
  let total = 0
  for (const session of time.data?.sessions ?? []) {
    if (!session.endedAt || session.startedAt < start) continue
    const length = session.endedAt - session.startedAt
    const index = Math.floor((session.startedAt - start) / DAY)
    if (index < 0 || index > 29 || length <= 0) continue
    days[index]! += length
    count += 1
    total += length
  }
  const most = Math.max(...days, 1)
  // No session in the last 30 days: no empty chart (C5).
  if (count === 0) return null
  return (
    <section className="sh-sessions" aria-labelledby="sessions-title">
      <div className="sh-sessions__head">
        <h2 id="sessions-title" className="sh-section-label">
          YOUR SESSIONS · LAST 30 DAYS
        </h2>
        <span className="sh-sessions__sum">
          {`${count} ${count === 1 ? 'session' : 'sessions'} · ${formatPlaytime(total)}`}
        </span>
      </div>
      <div className="sh-sessions__bars" aria-hidden="true">
        {days.map((ms, index) => (
          <i
            key={index}
            className={ms === most && ms > 0 ? 'sh-sessions__hi' : undefined}
            style={{ height: `${ms ? Math.max(8, (ms / most) * 100) : 4}%` }}
          />
        ))}
      </div>
      <div className="sh-sessions__axis" aria-hidden="true">
        <span>
          {new Date(start).toLocaleDateString([], {
            day: 'numeric',
            month: 'short',
          })}
        </span>
        <span>Today</span>
      </div>
    </section>
  )
}
