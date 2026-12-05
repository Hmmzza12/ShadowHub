import { usePlaytime } from './details-data'

const SHOWN = 10

/** "1 h 30 m", "2 h", "30 m": a session is short enough to show minutes. */
function length(ms: number) {
  const minutes = Math.max(1, Math.round(ms / 60_000))
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  if (hours === 0) return `${rest} m`
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} m`
}

/**
 * Studio's album page (ST4): the game's sessions listed like tracks, newest first, from the
 * recorded sessions only: the date, the time it started, how long it lasted.
 */
export function SessionTracks({ gameId }: { gameId: string }) {
  const time = usePlaytime(gameId)
  const sessions = (time.data?.sessions ?? [])
    .filter((session) => session.endedAt && session.endedAt > session.startedAt)
    .sort((a, b) => b.startedAt - a.startedAt)
  const shown = sessions.slice(0, SHOWN)
  return (
    <section className="sh-tracks" aria-labelledby="tracks-title">
      <div className="sh-sessions__head">
        <h2 id="tracks-title" className="sh-section-label">
          SESSIONS
        </h2>
        <span className="sh-sessions__sum">
          {sessions.length
            ? `${sessions.length} ${sessions.length === 1 ? 'session' : 'sessions'}`
            : 'No sessions recorded yet'}
        </span>
      </div>
      {shown.length ? (
        <ol className="sh-tracks__list">
          {shown.map((session, index) => {
            const started = new Date(session.startedAt)
            return (
              <li key={session.id} className="sh-track">
                <span className="sh-track__no" aria-hidden="true">
                  {String(sessions.length - index).padStart(2, '0')}
                </span>
                <span className="sh-track__date">
                  {started.toLocaleDateString([], {
                    weekday: 'short',
                    month: 'short',
                    day: 'numeric',
                  })}
                </span>
                <span className="sh-track__start">
                  {started.toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </span>
                <span className="sh-track__time">
                  {length(session.endedAt! - session.startedAt)}
                </span>
              </li>
            )
          })}
        </ol>
      ) : null}
      {sessions.length > SHOWN ? (
        <p className="sh-set-note">
          and {sessions.length - SHOWN} earlier{' '}
          {sessions.length - SHOWN === 1 ? 'session' : 'sessions'}
        </p>
      ) : null}
    </section>
  )
}
