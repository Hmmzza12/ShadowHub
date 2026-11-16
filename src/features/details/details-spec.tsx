import { useQuery } from '@tanstack/react-query'
import { formatPlaytime } from '@/components/library/game-text'
import { playIpc, type LibraryItem } from '@/lib/ipc'
import { saveIpc } from '@/lib/save-ipc'
import { formatBytes, type GameFacts } from './details-data'

const DAY = 86_400_000

function usePlaytime(gameId: string) {
  return useQuery({
    queryKey: ['playtime', gameId],
    queryFn: () => playIpc.time(gameId),
    retry: false,
  })
}

/** OB2: four big numbers under the hero. Unknown values say so; nothing is invented. */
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
  const cells: [string, string, string][] = [
    [
      'PLAY TIME',
      game.playedMs ? formatPlaytime(game.playedMs) : '—',
      game.playedMs
        ? `${sessions} ${sessions === 1 ? 'session' : 'sessions'} on this PC`
        : 'Not played yet',
    ],
    [
      'ACHIEVEMENTS',
      total ? `${unlocked} / ${total}` : '—',
      total
        ? `${Math.round((unlocked / total) * 100)}% unlocked`
        : 'None for this game yet',
    ],
    [
      'TIME TO BEAT',
      main ? formatPlaytime(main * 60_000) : '—',
      main ? `Main story · ${facts.completion!.source}` : 'Not known yet',
    ],
    [
      'SAVES',
      saves.data?.profiles.length ? String(copies.length) : '—',
      saves.data?.profiles.length
        ? `${copies.length === 1 ? 'copy' : 'copies'} · ${formatBytes(bytes)}`
        : 'No save folder yet',
    ],
  ]
  return (
    <dl className="sh-spec" aria-label="Key numbers">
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
  return (
    <section className="sh-sessions" aria-labelledby="sessions-title">
      <div className="sh-sessions__head">
        <h2 id="sessions-title" className="sh-section-label">
          YOUR SESSIONS · LAST 30 DAYS
        </h2>
        <span className="sh-sessions__sum">
          {count
            ? `${count} ${count === 1 ? 'session' : 'sessions'} · ${formatPlaytime(total)}`
            : 'No sessions in the last 30 days'}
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
