import { useEffect, useRef, useState } from 'react'
import { playSound } from '@/features/sound/engine'
import { useQueryClient } from '@tanstack/react-query'
import { Icon } from '@/components/icons'
import { playSessionSummary } from '@/features/motion/pack-3'
import { useRunningGame } from '@/features/shell/shell-data'
import { achievementIpc } from '@/lib/achievement-ipc'
import { saveIpc } from '@/lib/save-ipc'

/** A game that ran for less than this is not worth a summary. */
const MIN_SESSION_MS = 60_000
const SHOWN_MS = 9_000

interface Summary {
  gameId: string
  title: string
  minutes: number
  backedUp: boolean
  unlocked: { id: string; name: string; percent: number | null }[]
}

/**
 * D66 (26): when a game closes, a card says what happened: the time played (counting up), whether its
 * saves were backed up, and the achievements unlocked during the session, one by one. All of it is
 * real data from the session that just ended; a session under a minute shows nothing. It never
 * appears while a game runs (it is for the moment after) and it asks for nothing: it goes away by
 * itself, or on a click or Esc.
 */
export function SessionSummary({ tv = false }: { tv?: boolean }) {
  const running = useRunningGame()
  const client = useQueryClient()
  const last = useRef<{
    gameId: string
    title: string | null
    startedAt: number
  } | null>(null)
  const [summary, setSummary] = useState<Summary | null>(null)
  useEffect(() => {
    if (running) {
      if (running.startedAt !== null)
        last.current = {
          gameId: running.gameId,
          title: running.title,
          startedAt: running.startedAt,
        }
      return
    }
    const ended = last.current
    last.current = null
    if (!ended || Date.now() - ended.startedAt < MIN_SESSION_MS) return
    let cancelled = false
    // The backup and the achievement sync run as the game closes; they are asked a moment later.
    const timer = window.setTimeout(() => {
      void (async () => {
        const [saves, achievements] = await Promise.all([
          client
            .fetchQuery({
              queryKey: ['saves', 'view', ended.gameId],
              queryFn: () => saveIpc.view(ended.gameId),
              staleTime: 0,
            })
            .catch(() => null),
          client
            .fetchQuery({
              queryKey: ['achievements', 'details', ended.gameId],
              queryFn: () => achievementIpc.details(ended.gameId),
              staleTime: 0,
            })
            .catch(() => null),
        ])
        if (cancelled) return
        const backedUp = (saves?.profiles ?? []).some(
          (view) =>
            view.profile.gameId === ended.gameId &&
            view.history.some(
              (snapshot) =>
                snapshot.state === 'available' &&
                snapshot.createdAt >= ended.startedAt,
            ),
        )
        const unlocked = (achievements?.items ?? [])
          .filter(
            (item) =>
              item.state === 'unlocked' &&
              item.unlockedAt !== null &&
              item.unlockedAt >= ended.startedAt,
          )
          .map((item) => ({
            id: item.id,
            name: item.name,
            percent: item.globalPercent,
          }))
        setSummary({
          gameId: ended.gameId,
          title: ended.title ?? 'Game',
          minutes: Math.max(
            1,
            Math.round((Date.now() - ended.startedAt) / 60_000),
          ),
          backedUp,
          unlocked,
        })
      })()
    }, 1200)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [running, client])
  // It is for the moment after a game; while one runs, nothing shows.
  if (!summary || running) return null
  return <Card summary={summary} tv={tv} onDone={() => setSummary(null)} />
}

function Card({
  summary,
  tv,
  onDone,
}: {
  summary: Summary
  tv: boolean
  onDone: () => void
}) {
  const card = useRef<HTMLElement>(null)
  const hours = useRef<HTMLSpanElement>(null)
  const minutes = useRef<HTMLSpanElement>(null)
  const backup = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLUListElement>(null)
  useEffect(() => {
    if (!card.current) return
    playSound('sessionSummary')
    void playSessionSummary({
      card: card.current,
      hours: hours.current,
      minutes: minutes.current,
      backup: backup.current,
      unlocked: list.current?.querySelectorAll<HTMLElement>('li') ?? [],
      totalMinutes: summary.minutes,
    })
    const timer = window.setTimeout(onDone, SHOWN_MS)
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onDone()
    }
    window.addEventListener('keydown', key)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('keydown', key)
    }
    // Once, for this card.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const total = summary.minutes
  return (
    <section
      ref={card}
      className={tv ? 'sh-session sh-session--tv' : 'sh-session'}
      aria-label={`${summary.title}: your session`}
      role="status"
      onClick={onDone}
    >
      <h2 className="sh-session__title">{summary.title}</h2>
      <div className="sh-session__row">
        <div>
          <div className="sh-session__label">PLAYED</div>
          <div className="sh-session__big">
            +<span ref={hours}>{Math.floor(total / 60)}</span> h{' '}
            <span ref={minutes}>{total % 60}</span> m
          </div>
        </div>
        {summary.backedUp ? (
          <div ref={backup}>
            <div className="sh-session__label">SAVES</div>
            <div className="sh-session__saved">
              <Icon name="check" size={16} /> Backed up
            </div>
          </div>
        ) : null}
      </div>
      {summary.unlocked.length > 0 ? (
        <>
          <div className="sh-session__label sh-session__label--gap">
            UNLOCKED THIS SESSION
          </div>
          <ul className="sh-session__list" ref={list}>
            {summary.unlocked.slice(0, 4).map((item) => (
              <li key={item.id}>
                <Icon name="trophy" size={16} />
                <span>{item.name}</span>
                {item.percent !== null ? (
                  <span className="sh-session__percent">
                    {item.percent.toFixed(item.percent < 10 ? 1 : 0)}% of
                    players
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </section>
  )
}
