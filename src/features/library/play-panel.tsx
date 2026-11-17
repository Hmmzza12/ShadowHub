import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { playIpc, type LibraryItem, type PlaytimeCorrection } from '@/lib/ipc'
import { whileBusy } from '@/lib/poll'

export function PlayPanel({ game }: { game: LibraryItem }) {
  const client = useQueryClient()
  const [chosen, setChosen] = useState('')
  const [minutes, setMinutes] = useState('')
  const [reason, setReason] = useState('')
  const [confirmation, setConfirmation] = useState<{
    delta: number
    reason: string
    reverse: string | null
  } | null>(null)
  const choices = useQuery({
    queryKey: ['play', 'choices', game.id],
    queryFn: () => playIpc.choices(game.id),
    retry: false,
  })
  const statuses = useQuery({
    queryKey: ['play', 'statuses'],
    queryFn: playIpc.statuses,
    refetchInterval: whileBusy(2_000),
    retry: false,
  })
  const time = useQuery({
    queryKey: ['playtime', game.id],
    queryFn: () => playIpc.time(game.id),
    refetchInterval: whileBusy(2_000),
    retry: false,
  })
  const selected =
    chosen ||
    choices.data?.find((c) => c.preferred)?.associationId ||
    (choices.data?.length === 1 ? choices.data[0]?.associationId : '') ||
    ''
  const selection = choices.data?.find((c) => c.associationId === selected)
  const current = statuses.data?.find((s) => s.gameId === game.id)
  const active =
    current &&
    ['launching', 'waiting', 'running', 'failed'].includes(current.state)
  const launch = useMutation({
    mutationFn: () => playIpc.launch(game.id, selected || null),
    onSuccess: () =>
      client.invalidateQueries({ queryKey: ['play', 'statuses'] }),
  })
  const cancel = useMutation({
    mutationFn: (id: string) => playIpc.cancel(id),
    onSuccess: () => client.invalidateQueries({ queryKey: ['play'] }),
  })
  const correction = useMutation({
    mutationFn: () => {
      if (!confirmation) throw new Error('Review the adjustment first.')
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
  const delta = Math.round(Number(minutes) * 60_000)
  const valid =
    minutes.trim() !== '' &&
    Number.isFinite(delta) &&
    Number.isSafeInteger(delta) &&
    delta !== 0 &&
    Math.abs(delta) <= 3_155_760_000_000 &&
    reason.trim().length > 0 &&
    reason.length <= 512 &&
    (time.data?.localMs ?? 0) + delta >= 0
  const reverse = (entry: PlaytimeCorrection) =>
    setConfirmation({
      delta: -entry.deltaMs,
      reason: `Reversal: ${entry.reason}`.slice(0, 512),
      reverse: entry.id,
    })
  return (
    <section
      className="space-y-4 border-t border-border pt-4"
      aria-label="Play and playtime"
    >
      <h3 className="font-semibold">Play</h3>
      {choices.isPending ? <p>Checking launch options…</p> : null}
      {choices.isError ? (
        <p role="alert">
          Launch options could not be checked.{' '}
          <button onClick={() => void choices.refetch()}>Retry</button>
        </p>
      ) : null}
      <label htmlFor="launch-source">Launch source</label>
      <select
        id="launch-source"
        value={selected}
        onChange={(e) => setChosen(e.target.value)}
        disabled={launch.isPending || !!active}
      >
        <option value="">Choose a source</option>
        {choices.data?.map((c) => (
          <option key={c.associationId} value={c.associationId}>
            {c.label}
            {c.preferred ? ' (preferred)' : ''}
            {c.available ? '' : ' — unavailable'}
          </option>
        ))}
      </select>
      <p className="text-sm text-muted-foreground">
        {selection?.message ??
          'Select a source. An unavailable preference is never silently replaced.'}
      </p>
      <button
        className="primary-action"
        disabled={!selection?.available || launch.isPending || !!active}
        onClick={() => launch.mutate()}
      >
        {launch.isPending ? 'Preparing launch…' : 'Play'}
      </button>
      {current ? (
        <div role="status" aria-live="polite">
          <strong>{current.state.replace('_', ' ')}</strong>
          <p>{current.message}</p>
          {active ? (
            <button
              className="text-action"
              disabled={cancel.isPending}
              onClick={() => cancel.mutate(current.id)}
            >
              Stop tracking (leave game running)
            </button>
          ) : null}
          <details>
            <summary>Tracking candidates</summary>
            <ul className="max-h-40 overflow-auto text-xs">
              {current.candidates.map((p) => (
                <li className="break-all" key={p}>
                  {p}
                </li>
              ))}
            </ul>
          </details>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">
          Opening a launcher is not proof that a game started.
        </p>
      )}
      {[launch.error, cancel.error, statuses.error]
        .filter(Boolean)
        .map((error, i) => (
          <p key={i} className="form-error" role="alert">
            {message(error)}
          </p>
        ))}
      <h3 className="font-semibold">Playtime</h3>
      {correction.isSuccess ? (
        <p role="status">Correction saved to the local audit history.</p>
      ) : null}
      {time.isPending ? <p>Loading local sessions…</p> : null}
      {time.isError ? (
        <p role="alert">
          Playtime could not be read.{' '}
          <button onClick={() => void time.refetch()}>Retry</button>
        </p>
      ) : null}
      {time.data ? (
        <>
          <p className="tabular-nums">
            Local tracked time (including corrections):{' '}
            {duration(time.data.localMs)}
          </p>
          <p className="text-sm text-muted-foreground">
            Historical platform time is separate and may overlap local time.
            These values are not added together.
          </p>
          {time.data.reported.length ? (
            time.data.reported.map((r) => (
              <p key={r.gameSourceId}>
                Historical{' '}
                {game.sources.find((s) => s.gameSourceId === r.gameSourceId)
                  ?.sourceLabel ?? 'platform'}
                : {duration(r.reportedMs)}
              </p>
            ))
          ) : (
            <p>No historical platform time reported.</p>
          )}
          <details>
            <summary>Session history (latest 100)</summary>
            {time.data.sessions.length ? (
              <ul className="max-h-56 overflow-auto space-y-2">
                {time.data.sessions.map((s) => (
                  <li key={s.id}>
                    <time>{new Date(s.startedAt).toLocaleString()}</time> —{' '}
                    {s.state},{' '}
                    {s.endedAt === null
                      ? 'not closed'
                      : duration(s.endedAt - s.startedAt)}
                    {s.endReason ? (
                      <p className="text-sm">{s.endReason}</p>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : (
              <p>No locally tracked sessions yet.</p>
            )}
          </details>
          <p className="text-sm">
            Interrupted sessions end at the last observed process presence.
            Unobserved time after shutdown is not counted; adjust it explicitly
            if needed.
          </p>
          <details>
            <summary>Correct local playtime</summary>
            <form
              className="space-y-3 pt-3"
              onSubmit={(e) => {
                e.preventDefault()
                if (valid)
                  setConfirmation({
                    delta,
                    reason: reason.trim(),
                    reverse: null,
                  })
              }}
            >
              <label htmlFor="correction-minutes">
                Adjustment in minutes (negative subtracts)
              </label>
              <input
                id="correction-minutes"
                type="number"
                step="0.01"
                value={minutes}
                onChange={(e) => setMinutes(e.target.value)}
                disabled={correction.isPending}
                aria-describedby="correction-help"
              />
              <label htmlFor="correction-reason">Reason (required)</label>
              <input
                id="correction-reason"
                value={reason}
                maxLength={512}
                onChange={(e) => setReason(e.target.value)}
                disabled={correction.isPending}
                required
              />
              <p id="correction-help">
                Adds an audit entry; it never edits historical platform time or
                destroys a session. Zero adjustments and negative resulting
                totals are not accepted (a total of zero is allowed).
              </p>
              <button
                className="text-action"
                disabled={!valid || correction.isPending}
              >
                Review correction
              </button>
            </form>
            <ul>
              {time.data.corrections.map((c) => (
                <li key={c.id}>
                  {duration(c.deltaMs)} — {c.reason}
                  {!c.reversesId &&
                  !time.data?.corrections.some((r) => r.reversesId === c.id) ? (
                    <button
                      className="text-action"
                      disabled={correction.isPending}
                      onClick={() => reverse(c)}
                    >
                      Review reversal
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          </details>
        </>
      ) : null}
      {confirmation ? (
        <div
          className="rounded border border-border p-3"
          role="group"
          aria-label="Confirm playtime correction"
        >
          <p>
            Apply {duration(confirmation.delta)}? {confirmation.reason}
          </p>
          <button
            className="primary-action"
            disabled={correction.isPending}
            onClick={() => correction.mutate()}
          >
            Confirm correction
          </button>
          <button
            className="text-action"
            disabled={correction.isPending}
            onClick={() => setConfirmation(null)}
          >
            Cancel correction
          </button>
        </div>
      ) : null}
      {correction.error ? (
        <p role="alert" className="form-error">
          {message(correction.error)}
        </p>
      ) : null}
    </section>
  )
}
function message(error: unknown) {
  return typeof error === 'string'
    ? error
    : error instanceof Error
      ? error.message
      : 'Operation failed. Try again.'
}
function duration(ms: number) {
  return `${ms < 0 ? '−' : ''}${(Math.abs(ms) / 60_000).toLocaleString(undefined, { maximumFractionDigits: 2 })} min`
}
