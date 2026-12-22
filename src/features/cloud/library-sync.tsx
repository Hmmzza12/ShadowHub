import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Button } from '@/components/feedback/button'
import {
  Chip,
  RowActions,
  Segmented,
  SettingRow,
  SettingsSection,
  Toggle,
} from '@/features/settings/settings-controls'
import { ago } from '@/features/shell/shell-data'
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
  const data = status.data
  const busy = sync.isPending || toggle.isPending || undo.isPending
  const error = sync.error ?? toggle.error ?? undo.error ?? data?.errorCode
  const on = !!data?.enabled
  const lines = review ? summaryLines(review.summary) : []
  return (
    <>
      <SettingsSection title="What syncs">
        <SettingRow
          title="Game saves"
          description="A copy goes up after you play. Each game's Cloud saves are below."
        >
          <Chip tone={paid ? 'ok' : undefined}>
            {paid ? 'Per game' : 'Cloud plan'}
          </Chip>
        </SettingRow>
        <SettingRow
          id="library-sync"
          title="Library"
          description={
            paid
              ? `Favorites, hidden games, status, your edited titles and details, artwork choices, and play time. Paths and installs stay on each PC.${on ? (data?.lastSync ? ` Last synced ${ago(data.lastSync)}.` : ' Not synced yet.') : ''}`
              : 'Favorites, hidden games, status, your edits and play time on your PCs. Available with Cloud and Cloud Plus.'
          }
        >
          <RowActions>
            {on ? (
              <Button
                variant="ghost"
                disabled={busy}
                onClick={() => sync.mutate(null)}
              >
                Sync now
              </Button>
            ) : null}
            <Toggle
              label="Sync this PC's library and settings"
              describedBy="library-sync-desc"
              checked={on}
              disabled={!paid || busy || !data}
              onChange={(next) => toggle.mutate(next)}
            />
          </RowActions>
        </SettingRow>
        <SettingRow
          title="Settings and themes"
          description="Your theme, library layout and reduce motion. They sync together with your library."
        >
          <Chip tone={on ? 'ok' : undefined}>{on ? 'On' : 'Off'}</Chip>
        </SettingRow>
      </SettingsSection>
      {grace && (
        <p className="sh-set-note" role="status">
          Your plan is in its grace period: this PC can receive changes but not
          send them.
        </p>
      )}

      {review || (on && data?.pendingReview) ? (
        <SettingsSection title="Changes from your other PCs">
          <SettingRow
            title={
              review
                ? review.firstSync
                  ? 'First sync on this PC'
                  : 'Review changes from your other PCs'
                : 'Changes are waiting'
            }
            description={
              review
                ? review.firstSync
                  ? "This PC's library is merged with your other PCs. Nothing is removed from this PC, and you can undo for 7 days."
                  : 'Nothing changes on this PC until you apply. You can undo for 7 days.'
                : 'Changes from your other PCs are waiting for your review.'
            }
            extra={
              review ? (
                <div className="sh-set-form">
                  {lines.length ? (
                    <ul
                      className="sh-set-changes"
                      aria-label="Changes on this PC"
                    >
                      {lines.map((line) => (
                        <li key={line}>{line}</li>
                      ))}
                    </ul>
                  ) : (
                    <p className="sh-set-row__desc">
                      Nothing on this PC changes.
                    </p>
                  )}
                  {review.settingsDiffer ? (
                    <Segmented
                      label="Settings"
                      value={choice}
                      options={[
                        ['keep_local', "Keep this PC's settings"],
                        ['use_cloud', 'Use the settings from your other PCs'],
                      ]}
                      onChange={setChoice}
                    />
                  ) : null}
                  <div className="sh-set-form__foot">
                    <Button
                      variant="primary"
                      disabled={busy}
                      onClick={() =>
                        sync.mutate({
                          accept: true,
                          ...(review.settingsDiffer
                            ? { settings: choice }
                            : {}),
                        })
                      }
                    >
                      Apply all
                    </Button>
                    <Button
                      variant="ghost"
                      disabled={busy}
                      onClick={() => setReview(null)}
                    >
                      Not now
                    </Button>
                  </div>
                </div>
              ) : undefined
            }
          >
            {!review ? (
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() => sync.mutate(null)}
              >
                Review changes
              </Button>
            ) : null}
          </SettingRow>
        </SettingsSection>
      ) : null}

      {data?.undoUntil ? (
        <p className="sh-set-note">
          <button
            type="button"
            className="sh-set-link"
            disabled={busy}
            onClick={() => undo.mutate()}
          >
            Undo the last sync from your other PCs
          </button>{' '}
          (until {new Date(data.undoUntil).toLocaleDateString()})
        </p>
      ) : null}
      {!!remote.data?.length && (
        <details className="sh-set-more">
          <summary>Games from your other PCs ({remote.data.length})</summary>
          <p className="sh-set-note">
            Not on this PC. Their favorites, status and playtime are kept and
            arrive when you install or add the game here.
          </p>
          <ul className="sh-set-changes" aria-label="Games from your other PCs">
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
      {notice && (
        <p className="sh-set-note" role="status">
          {notice}
        </p>
      )}
      {error && (
        <p className="sh-set-error" role="alert">
          {cloudError(error)}
        </p>
      )}
    </>
  )
}
