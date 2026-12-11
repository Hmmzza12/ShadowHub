import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { playIpc, type LibraryItem, type PlaytimeCorrection } from '@/lib/ipc'
import { whileBusy } from '@/lib/poll'
import { hoursAndMinutes } from './properties-format'
import { Btn, Field, Pane, Row, Section } from './properties-kit'

const DAY = 86_400_000

function message(error: unknown) {
  return typeof error === 'string'
    ? error
    : error instanceof Error
      ? error.message
      : 'That could not be saved. Try again.'
}

/** Play time with the store's own figure and the time tracked here kept apart (design 04 v2). */
export function TimeTab({ game }: { game: LibraryItem }) {
  const client = useQueryClient()
  const time = useQuery({
    queryKey: ['playtime', game.id],
    queryFn: () => playIpc.time(game.id),
    refetchInterval: whileBusy(2_000),
    retry: false,
  })
  const [adjusting, setAdjusting] = useState(false)
  const [history, setHistory] = useState(false)
  const [minutes, setMinutes] = useState('')
  const [reason, setReason] = useState('')
  const [confirmation, setConfirmation] = useState<{
    delta: number
    reason: string
    reverse: string | null
  } | null>(null)
  const correction = useMutation({
    mutationFn: () => {
      if (!confirmation) throw new Error('Review the change first.')
      return playIpc.correct(
        game.id,
        confirmation.delta,
        confirmation.reason,
        confirmation.reverse,
      )
    },
    onSuccess: async () => {
      setConfirmation(null)
      setMinutes('')
      setReason('')
      await client.invalidateQueries({ queryKey: ['playtime', game.id] })
      await client.invalidateQueries({ queryKey: ['library'] })
    },
  })
  const store = (time.data?.reported ?? []).reduce(
    (sum, entry) => sum + entry.reportedMs,
    0,
  )
  const storeName =
    game.sources.length === 1
      ? game.sources[0]!.sourceLabel.replace(/ Games Store$/, '')
      : 'the store'
  const tracked = time.data?.localMs ?? 0
  // The last 30 days, one bar a day, today last.
  const days = useMemo(() => {
    const sessions = time.data?.sessions ?? []
    const midnight = new Date()
    midnight.setHours(0, 0, 0, 0)
    const first = midnight.getTime() - 29 * DAY
    const spent = Array.from({ length: 30 }, () => 0)
    let count = 0
    let total = 0
    for (const session of sessions) {
      const length = (session.endedAt ?? session.startedAt) - session.startedAt
      const day = Math.floor((session.startedAt - first) / DAY)
      if (day < 0 || day > 29 || length <= 0) continue
      spent[day]! += length
      count += 1
      total += length
    }
    return { spent, peak: Math.max(...spent, 1), count, total }
  }, [time.data])
  const delta = Math.round(Number(minutes) * 60_000)
  const valid =
    minutes.trim() !== '' &&
    Number.isFinite(delta) &&
    Number.isSafeInteger(delta) &&
    delta !== 0 &&
    Math.abs(delta) <= 3_155_760_000_000 &&
    reason.trim().length > 0 &&
    tracked + delta >= 0
  const reverse = (entry: PlaytimeCorrection) =>
    setConfirmation({
      delta: -entry.deltaMs,
      reason: `Reversal: ${entry.reason}`.slice(0, 512),
      reverse: entry.id,
    })
  return (
    <Pane
      title="Play time"
      description="Time from the store and time tracked here, kept separately."
    >
      <div className="sh-pw__stats">
        <div className="sh-pw__stat">
          <span>TOTAL</span>
          <b>{hoursAndMinutes(game.playedMs ?? tracked + store)}</b>
        </div>
        <div className="sh-pw__stat">
          <span>FROM {storeName.toUpperCase()}</span>
          <b>{hoursAndMinutes(store)}</b>
        </div>
        <div className="sh-pw__stat">
          <span>TRACKED HERE</span>
          <b>{hoursAndMinutes(tracked)}</b>
        </div>
      </div>
      <Section label="Last 30 days">
        <div className="sh-pw__chart-head">
          <span>LAST 30 DAYS</span>
          <span>
            {days.count} {days.count === 1 ? 'session' : 'sessions'}
            {days.count ? ` · ${hoursAndMinutes(days.total)}` : ''}
          </span>
        </div>
        <div className="sh-pw__bars" role="img" aria-label="Play time per day">
          {days.spent.map((spent, index) => (
            <i
              key={index}
              data-on={spent > 0 || undefined}
              style={{
                height: `${Math.max(4, Math.round((spent / days.peak) * 100))}%`,
              }}
            />
          ))}
        </div>
      </Section>
      <Section>
        <Row
          title="Correct play time"
          hint="Add or remove minutes. A note is kept in the history."
        >
          <Btn
            aria-expanded={adjusting}
            onClick={() => setAdjusting(!adjusting)}
          >
            Adjust…
          </Btn>
        </Row>
        {adjusting ? (
          <div className="sh-pw__sub">
            <Row title="Minutes" hint="A negative number takes time off.">
              <Field
                label="Minutes to add or remove"
                value={minutes}
                placeholder="30"
                maxLength={12}
                mono
                onCommit={setMinutes}
              />
            </Row>
            <Row title="Reason" hint="Kept with the change.">
              <Field
                label="Reason for the change"
                value={reason}
                placeholder="Played offline"
                onCommit={setReason}
              />
            </Row>
            <Row
              title={
                confirmation
                  ? `Apply ${hoursAndMinutes(confirmation.delta)}?`
                  : 'Review the change'
              }
              hint={confirmation ? confirmation.reason : undefined}
            >
              {confirmation ? (
                <>
                  <Btn
                    tone="primary"
                    disabled={correction.isPending}
                    onClick={() => correction.mutate()}
                  >
                    Apply
                  </Btn>
                  <Btn onClick={() => setConfirmation(null)}>Cancel</Btn>
                </>
              ) : (
                <Btn
                  tone="primary"
                  disabled={!valid}
                  onClick={() =>
                    setConfirmation({
                      delta,
                      reason: reason.trim(),
                      reverse: null,
                    })
                  }
                >
                  Review
                </Btn>
              )}
            </Row>
            {(time.data?.corrections ?? []).map((entry) => (
              <Row
                key={entry.id}
                title={hoursAndMinutes(entry.deltaMs)}
                hint={entry.reason}
              >
                {!entry.reversesId &&
                !time.data?.corrections.some(
                  (r) => r.reversesId === entry.id,
                ) ? (
                  <Btn
                    disabled={correction.isPending}
                    onClick={() => reverse(entry)}
                  >
                    Undo
                  </Btn>
                ) : null}
              </Row>
            ))}
            {correction.isError ? (
              <p role="alert" className="sh-pw__error">
                {message(correction.error)}
              </p>
            ) : null}
          </div>
        ) : null}
        <Row title="Session history" hint="Last 100 sessions">
          <Btn aria-expanded={history} onClick={() => setHistory(!history)}>
            {history ? 'Hide' : 'View'}
          </Btn>
        </Row>
        {history ? (
          <div className="sh-pw__sub">
            {time.data?.sessions.length ? (
              time.data.sessions.map((session) => (
                <Row
                  key={session.id}
                  title={new Date(session.startedAt).toLocaleString([], {
                    dateStyle: 'medium',
                    timeStyle: 'short',
                  })}
                >
                  <span className="sh-pw__val">
                    {session.endedAt === null
                      ? 'Not finished'
                      : hoursAndMinutes(session.endedAt - session.startedAt)}
                  </span>
                </Row>
              ))
            ) : (
              <Row title="No sessions tracked here yet" />
            )}
          </div>
        ) : null}
      </Section>
      {time.isError ? (
        <p role="alert" className="sh-pw__error">
          Play time could not be read.
        </p>
      ) : null}
    </Pane>
  )
}
