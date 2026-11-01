import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  cloudError,
  cloudIpc as ipc,
  type LibraryConfirm,
  type LibraryOutcome,
  type LibrarySettingsChoice,
  type LibrarySummary,
} from '@/lib/cloud-ipc'

type Review = Extract<LibraryOutcome, { state: 'review' }>
const statusName = (status: string) =>
  (
    ({
      wanted: 'Wanted',
      backlog: 'Backlog',
      playing: 'Playing',
      completed: 'Completed',
    }) as Record<string, string>
  )[status] ?? status
const count = (n: number, one: string, many: string) =>
  `${n.toLocaleString()} ${n === 1 ? one : many}`

function summaryLines(s: LibrarySummary): string[] {
  return [
    s.favorites ? count(s.favorites, 'favorite', 'favorites') : '',
    s.hidden ? count(s.hidden, 'hidden game', 'hidden games') : '',
    s.shown ? count(s.shown, 'game shown again', 'games shown again') : '',
    s.statuses ? count(s.statuses, 'status change', 'status changes') : '',
    s.editedFields
      ? count(
          s.editedFields,
          'edited title or detail',
          'edited titles or details',
        )
      : '',
    s.settings ? count(s.settings, 'setting', 'settings') : '',
    s.sessions ? count(s.sessions, 'play session', 'play sessions') : '',
    s.artwork ? count(s.artwork, 'artwork choice', 'artwork choices') : '',
    s.matches ? count(s.matches, 'metadata match', 'metadata matches') : '',
    s.notOnThisPc
      ? `${count(s.notOnThisPc, 'game', 'games')} from other PCs that are not on this PC`
      : '',
  ].filter(Boolean)
}

/** Library and settings sync between PCs (Cloud and Cloud Plus). */
export function LibrarySync({
  paid,
  grace,
}: {
  paid: boolean
  grace: boolean
}) {
  const client = useQueryClient()
  const status = useQuery({
    queryKey: ['cloud', 'library'],
    queryFn: ipc.libraryStatus,
    enabled: paid,
    retry: false,
    refetchInterval: 5000,
  })
  // Keyed on the last sync, so a background sync refreshes the list (F27).
  const remote = useQuery({
    queryKey: ['cloud', 'library', 'remote', status.data?.lastSync ?? null],
    queryFn: () => ipc.libraryRemoteGames(),
    enabled: paid && !!status.data?.firstSyncDone,
    retry: false,
  })
  const [review, setReview] = useState<Review | null>(null)
  const [choice, setChoice] = useState<LibrarySettingsChoice>('keep_local')
  const [notice, setNotice] = useState('')
  const refresh = () =>
    client.invalidateQueries({ queryKey: ['cloud', 'library'] })
  const sync = useMutation({
    mutationFn: (confirm: LibraryConfirm | null) => ipc.librarySync(confirm),
    onSuccess: (outcome) => {
      if (outcome.state === 'review') {
        setReview(outcome)
        setNotice('')
        return
      }
      setReview(null)
      const lines = summaryLines(outcome.summary)
      setNotice(
        (lines.length
          ? `Updated from your other PCs: ${lines.join(', ')}.`
          : 'Your library is up to date.') +
          (outcome.downloadOnly
            ? ' Changes on this PC are kept here until your plan is active again.'
            : ''),
      )
    },
    onSettled: refresh,
  })
  const toggle = useMutation({
    mutationFn: (enabled: boolean) => ipc.libraryEnable(enabled),
    onSuccess: (_, enabled) => {
      setReview(null)
      setNotice('')
      if (enabled) sync.mutate(null)
    },
    onSettled: refresh,
  })
  const undo = useMutation({
    mutationFn: () => ipc.libraryUndo(),
    onSuccess: () => {
      setReview(null)
      setNotice(
        "Undone on this PC. Your other PCs keep their library. Turn sync back on when you're ready.",
      )
    },
    onSettled: refresh,
  })
  if (!paid)
    return (
      <section className="settings-panel" aria-labelledby="library-sync-title">
        <h3 id="library-sync-title">Library and settings sync</h3>
        <p>Available with Cloud and Cloud Plus.</p>
      </section>
    )
  const data = status.data
  const busy = sync.isPending || toggle.isPending || undo.isPending
  const error = sync.error ?? toggle.error ?? undo.error ?? data?.errorCode
  return (
    <section className="settings-panel" aria-labelledby="library-sync-title">
      <h3 id="library-sync-title">Library and settings sync</h3>
      <p>
        Shares favorites, hidden games, status, your edited titles and details,
        playtime, and your theme and layout between your PCs. Everything is
        encrypted on this PC before upload. Paths, installs and controller
        settings stay on each PC.
      </p>
      {grace && (
        <p role="status">
          Your plan is in its grace period: this PC can receive changes but not
          send them.
        </p>
      )}
      <label>
        <input
          type="checkbox"
          checked={!!data?.enabled}
          disabled={busy || !data}
          onChange={(e) => toggle.mutate(e.target.checked)}
        />
        Sync this PC&apos;s library and settings
      </label>
      {data?.enabled && (
        <>
          <p>
            {data.lastSync
              ? `Last synced ${new Date(data.lastSync).toLocaleString()}.`
              : 'Not synced yet.'}
          </p>
          <button
            className="settings-button secondary"
            disabled={busy}
            onClick={() => sync.mutate(null)}
          >
            {data.pendingReview && !review ? 'Review changes' : 'Sync now'}
          </button>
          {data.pendingReview && !review && (
            <p role="status">
              Changes from your other PCs are waiting for your review.
            </p>
          )}
        </>
      )}
      {review && (
        <fieldset className="settings-form">
          <legend>
            {review.firstSync
              ? 'First sync on this PC'
              : 'Review changes from your other PCs'}
          </legend>
          <p>
            {review.firstSync
              ? "This PC's library is merged with your other PCs. Nothing is removed from this PC, and you can undo for 7 days."
              : 'Many games would change. You can undo for 7 days.'}
          </p>
          {summaryLines(review.summary).length ? (
            <ul aria-label="Changes on this PC">
              {summaryLines(review.summary).map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          ) : (
            <p>Nothing on this PC changes.</p>
          )}
          {review.settingsDiffer && (
            <div role="radiogroup" aria-label="Settings">
              <label>
                <input
                  type="radio"
                  name="library-settings"
                  checked={choice === 'keep_local'}
                  onChange={() => setChoice('keep_local')}
                />
                Keep this PC&apos;s settings
              </label>
              <label>
                <input
                  type="radio"
                  name="library-settings"
                  checked={choice === 'use_cloud'}
                  onChange={() => setChoice('use_cloud')}
                />
                Use the settings from your other PCs
              </label>
            </div>
          )}
          <button
            className="settings-button"
            disabled={busy}
            onClick={() =>
              sync.mutate({
                accept: true,
                ...(review.settingsDiffer ? { settings: choice } : {}),
              })
            }
          >
            Apply
          </button>
          <button
            className="settings-button secondary"
            disabled={busy}
            onClick={() => setReview(null)}
          >
            Not now
          </button>
        </fieldset>
      )}
      {data?.undoUntil && (
        <button
          className="settings-button secondary"
          disabled={busy}
          onClick={() => undo.mutate()}
        >
          Undo the last sync from your other PCs (until{' '}
          {new Date(data.undoUntil).toLocaleDateString()})
        </button>
      )}
      {!!remote.data?.length && (
        <details>
          <summary>Games from your other PCs ({remote.data.length})</summary>
          <p className="field-help">
            Not on this PC. Their favorites, status and playtime are kept and
            arrive when you install or add the game here.
          </p>
          <ul aria-label="Games from your other PCs">
            {remote.data.map((game) => (
              <li key={game.key}>
                {game.name ?? 'Unnamed game'}
                {game.favorite ? ' · Favorite' : ''}
                {game.status ? ` · ${statusName(game.status)}` : ''}
              </li>
            ))}
          </ul>
        </details>
      )}
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert">{cloudError(error)}</p>}
    </section>
  )
}
