import { sessionLength, usePlaytime } from '@/features/details/details-data'

const SHOWN = 4

/**
 * Studio's TV game page (STV3): the game's recorded sessions as a track list, newest first: the
 * number, the date, the time it started and how long it lasted. Only recorded sessions are shown.
 */
export function TvSessions({ gameId }: { gameId: string }) {
  const time = usePlaytime(gameId)
  const sessions = (time.data?.sessions ?? [])
    .filter((session) => session.endedAt && session.endedAt > session.startedAt)
    .sort((a, b) => b.startedAt - a.startedAt)
  if (!sessions.length)
    return (
      <div className="tv-list-empty">
        {time.isPending ? '' : 'No sessions recorded yet.'}
      </div>
    )
  return (
    <>
      <ol className="tv-tracks" aria-label="Sessions">
        {sessions.slice(0, SHOWN).map((session, index) => {
          const started = new Date(session.startedAt)
          return (
            <li key={session.id} className="tv-track">
              <span className="tv-track__no" aria-hidden="true">
                {String(sessions.length - index).padStart(2, '0')}
              </span>
              <span className="tv-track__date">
                {started.toLocaleDateString([], {
                  month: 'short',
                  day: 'numeric',
                })}
              </span>
              <span className="tv-track__start">
                {started.toLocaleTimeString([], {
                  hour: '2-digit',
                  minute: '2-digit',
                })}
              </span>
              <span className="tv-track__time">
                {sessionLength(session.endedAt! - session.startedAt)}
              </span>
            </li>
          )
        })}
      </ol>
      {sessions.length > SHOWN ? (
        <p className="tv-tracks__more">
          and {sessions.length - SHOWN} earlier{' '}
          {sessions.length - SHOWN === 1 ? 'session' : 'sessions'}
        </p>
      ) : null}
    </>
  )
}
