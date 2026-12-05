import { useMemo, useState } from 'react'
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { Button } from '@/components/feedback/button'
import { ModalDialog } from '@/components/feedback/modal-dialog'
import { SaveStatus } from '@/components/library/save-status'
import { formatBytes } from '@/features/details/details-data'
import { toasts } from '@/features/feedback/toast-queue'
import { useLaunchStatuses } from '@/features/library/library-data'
import { CachedArtwork } from '@/features/library/cached-artwork'
import { SaveManagement } from '@/features/saves/save-management'
import { ago, useProfileState } from '@/features/shell/shell-data'
import { RestorePoints } from '@/features/cloud/restore-points'
import { appIpc } from '@/lib/app-ipc'
import { libraryIpc, type LibraryItem } from '@/lib/ipc'
import {
  saveError,
  saveIpc,
  type SaveProfileView,
  type SaveSnapshot,
} from '@/lib/save-ipc'
import { cn } from '@/lib/utils'
import {
  Segmented,
  SettingRow,
  SettingsSection,
  Toggle,
} from './settings-controls'
import './saves-pages.css'

const REASON: Record<string, string> = {
  manual: 'Backed up by hand',
  post_session: 'After playing · automatic',
  pre_restore: 'Safety copy, made before a restore',
  external: 'Changed outside SHADOW HUB',
}
const KEEP = [
  ['5', '5'],
  ['10', '10'],
  ['20', '20'],
  ['1000', 'All'],
] as const

/** A copy's time in words: "Today, 21:10", "Monday, 20:17", "Oct 28, 22:04". */
function when(at: number, now = Date.now()) {
  const date = new Date(at)
  const time = date.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  })
  const days = Math.floor((startOfDay(now) - startOfDay(at)) / 86_400_000)
  if (days === 0) return `Today, ${time}`
  if (days === 1) return `Yesterday, ${time}`
  if (days < 7)
    return `${date.toLocaleDateString([], { weekday: 'long' })}, ${time}`
  return `${date.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${time}`
}
function startOfDay(at: number) {
  const date = new Date(at)
  date.setHours(0, 0, 0, 0)
  return date.getTime()
}

/** Every game's copies, newest first, from the saves view. */
function byGame(profiles: SaveProfileView[]) {
  const games = new Map<
    string,
    {
      copies: number
      last: SaveSnapshot | null
      bytes: number
      active: string | null
    }
  >()
  for (const view of profiles) {
    const entry = games.get(view.profile.gameId) ?? {
      copies: 0,
      last: null,
      bytes: 0,
      active: null,
    }
    const available = view.history.filter((s) => s.state !== 'pruned')
    entry.copies += available.length
    entry.bytes += view.bytes
    const newest = available[0] ?? null
    if (newest && (!entry.last || newest.createdAt > entry.last.createdAt))
      entry.last = newest
    if (view.profile.active && !entry.active) entry.active = view.profile.id
    games.set(view.profile.gameId, entry)
  }
  return games
}

function useSavesView(gameId: string | null) {
  return useQuery({
    queryKey: ['saves', gameId],
    queryFn: () => saveIpc.view(gameId),
    retry: false,
    refetchInterval: 5000,
  })
}

/** Settings › Saves & backups (Batch F1). */
export function SavesPage() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const view = useSavesView(null)
  const about = useQuery({
    queryKey: ['app', 'about'],
    queryFn: appIpc.about,
    staleTime: Infinity,
    retry: false,
  })
  const games = useInfiniteQuery({
    queryKey: ['library', 'saves-list'],
    initialPageParam: 0,
    queryFn: ({ pageParam }) =>
      libraryIpc.page(pageParam, 50, 'saves', '', {
        sort: 'name',
        installedOnly: false,
      }),
    getNextPageParam: (last, pages) => {
      const loaded = pages.reduce((sum, page) => sum + page.items.length, 0)
      return loaded < last.total ? loaded : undefined
    },
    retry: false,
  })
  const launches = useLaunchStatuses()
  const running = new Set(
    (launches.data ?? [])
      .filter((s) => s.state === 'running')
      .map((s) => s.gameId),
  )
  const items = useMemo(
    () => games.data?.pages.flatMap((page) => page.items) ?? [],
    [games.data],
  )
  const perGame = useMemo(() => byGame(view.data?.profiles ?? []), [view.data])
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['saves'] })
    void queryClient.invalidateQueries({ queryKey: ['library'] })
  }
  const backup = useMutation({
    mutationFn: async (game: LibraryItem) => {
      const profile = perGame.get(game.id)?.active
      if (!profile) throw 'This game has no active save location.'
      return saveIpc.backup(profile)
    },
    onSuccess: (_, game) =>
      toasts.done({ title: 'Backed up', detail: game.title }),
    onSettled: refresh,
  })
  const backupAll = useMutation({
    mutationFn: async () => {
      let made = 0
      for (const [gameId, entry] of perGame) {
        if (!entry.active || running.has(gameId)) continue
        await saveIpc.backup(entry.active)
        made += 1
      }
      return made
    },
    onSuccess: (made) =>
      toasts.done({
        title: 'Backed up',
        detail: `${made} ${made === 1 ? 'game' : 'games'}`,
      }),
    onSettled: refresh,
  })
  const settings = useMutation({
    mutationFn: saveIpc.settings,
    onSettled: refresh,
  })
  const [advanced, setAdvanced] = useState(false)

  if (view.isPending)
    return (
      <div
        className="sh-sum sh-sum--loading"
        aria-busy="true"
        aria-label="Loading saves"
      />
    )
  if (view.isError)
    return (
      <div className="sh-alert sh-alert--problem" role="alert">
        <span>
          <b>Your save backups could not be read.</b> They are still on this PC.
        </span>
        <span className="sh-alert__actions">
          <Button variant="secondary" onClick={() => void view.refetch()}>
            Try again
          </Button>
        </span>
      </div>
    )

  const data = view.data!
  const withLocation = perGame.size
  const protectedGames = [...perGame.values()].filter((g) => g.last).length
  const copies = [...perGame.values()].reduce((sum, g) => sum + g.copies, 0)
  const latest = [...perGame.entries()]
    .filter(([, g]) => g.last)
    .sort((a, b) => b[1].last!.createdAt - a[1].last!.createdAt)[0]
  const conflict = items.find((game) => game.saveStatus === 'conflict')
  const interrupted = data.jobs.filter(
    (j) =>
      ['prepared', 'applying', 'needs_recovery'].includes(j.state) ||
      j.errorCode,
  )
  const openGame = (game: LibraryItem, tab?: 'saves') =>
    void navigate({
      to: '/game/$gameId',
      params: { gameId: game.id },
      search: tab ? { tab } : {},
    })
  const history = (game: LibraryItem) =>
    void navigate({ to: '/settings', search: { page: 'saves', game: game.id } })

  return (
    <>
      {interrupted.length ? (
        <div className="sh-alert sh-alert--warning" role="alert">
          <span>
            <b>A restore did not finish.</b> Your files are safe; check it
            before backing up again.
          </span>
          <span className="sh-alert__actions">
            <Button variant="secondary" onClick={() => setAdvanced(true)}>
              Review…
            </Button>
          </span>
        </div>
      ) : null}

      <div className="sh-sum" role="group" aria-label="Summary">
        <div className="sh-sum__card">
          <div className="sh-sum__k">PROTECTED</div>
          <div className="sh-sum__v">
            {protectedGames} of {withLocation}{' '}
            {withLocation === 1 ? 'game' : 'games'}
          </div>
          <div className="sh-sum__m">
            {withLocation === 0
              ? 'No save locations yet'
              : withLocation === protectedGames
                ? 'Every game with a save location has a backup'
                : `${withLocation - protectedGames} not backed up yet`}
          </div>
        </div>
        <div className="sh-sum__card">
          <div className="sh-sum__k">LAST BACKUP</div>
          <div className="sh-sum__v">
            {latest ? ago(latest[1].last!.createdAt) : 'None yet'}
          </div>
          <div className="sh-sum__m">
            {latest
              ? `${data.gameTitles[latest[0]] ?? 'A game'}, ${(REASON[latest[1].last!.reason] ?? '').toLowerCase().replace(' · automatic', '') || 'backed up'}`
              : 'Play a game, or press Back up now'}
          </div>
        </div>
        <div className="sh-sum__card">
          <div className="sh-sum__k">ON THIS PC</div>
          <div className="sh-sum__v">
            {copies === 0
              ? 'Nothing yet'
              : formatBytes(data.storedBytes ?? data.totalBytes)}
          </div>
          <div className="sh-sum__m">
            {copies} {copies === 1 ? 'copy' : 'copies'}
            {about.data ? (
              <>
                {' · '}
                <span className="sh-set-path">
                  {about.data.dataFolder}\saves
                </span>
              </>
            ) : null}
          </div>
        </div>
      </div>

      {conflict ? (
        <div className="sh-alert sh-alert--problem">
          <span>
            <b>{conflict.title} has a save conflict.</b> This PC and Cloud both
            changed it. Nothing is lost until you choose.
          </span>
          <span className="sh-alert__actions">
            <Button
              variant="secondary"
              onClick={() => openGame(conflict, 'saves')}
            >
              Resolve…
            </Button>
          </span>
        </div>
      ) : null}

      <section className="sh-set-sec" aria-labelledby="saves-games">
        <div className="sh-set-sec__head">
          <h2 className="sh-set-sec__label" id="saves-games">
            Games
          </h2>
          <span className="sh-set-buttons">
            <Button
              variant="ghost"
              onClick={() =>
                void navigate({
                  to: '/settings',
                  search: { page: 'restore-pc' },
                })
              }
            >
              Restore this PC…
            </Button>
            <Button
              variant="secondary"
              busy={backupAll.isPending}
              busyLabel="Backing up…"
              disabled={withLocation === 0}
              onClick={() => backupAll.mutate()}
            >
              Back up all now
            </Button>
          </span>
        </div>
        {withLocation === 0 ? (
          <div className="sh-set-grp sh-glist--empty">
            <p>
              <b>No save locations yet.</b> SHADOW HUB backs up a game once it
              knows where the game keeps its saves. Open a game and choose{' '}
              <i>Set location…</i> in its Saves card.
            </p>
          </div>
        ) : (
          <div
            className="sh-set-grp"
            role="table"
            aria-label="Games with save backups"
          >
            <div className="sh-glist sh-glist--head" role="row">
              <span role="columnheader">
                <span className="sr-only">Cover</span>
              </span>
              <span role="columnheader">GAME</span>
              <span role="columnheader">STATUS</span>
              <span role="columnheader">LAST BACKUP</span>
              <span role="columnheader">COPIES</span>
              <span role="columnheader">
                <span className="sr-only">Action</span>
              </span>
            </div>
            {items.map((game) => {
              const entry = perGame.get(game.id)
              const busyRow =
                backup.isPending && backup.variables?.id === game.id
              return (
                <div className="sh-glist" role="row" key={game.id}>
                  <span
                    role="cell"
                    className="sh-glist__art"
                    aria-hidden="true"
                  >
                    {game.coverId ? (
                      <CachedArtwork
                        id={game.coverId}
                        alt=""
                        className="sh-glist__img"
                        fallback={null}
                      />
                    ) : null}
                  </span>
                  <span role="cell" className="sh-glist__name">
                    {game.title}
                  </span>
                  <span role="cell">
                    {entry?.last || game.saveStatus === 'conflict' ? (
                      <SaveStatus status={game.saveStatus ?? 'local'} />
                    ) : (
                      <span className="sh-glist__muted">No backup yet</span>
                    )}
                  </span>
                  <span role="cell" className="sh-glist__muted">
                    {entry?.last ? ago(entry.last.createdAt) : 'Never'}
                  </span>
                  <span role="cell" className="sh-glist__muted">
                    {entry?.copies ?? 0}
                  </span>
                  <span role="cell" className="sh-glist__action">
                    {game.saveStatus === 'conflict' ? (
                      <Button
                        variant="secondary"
                        onClick={() => openGame(game, 'saves')}
                      >
                        Resolve…
                      </Button>
                    ) : entry?.last ? (
                      <button
                        type="button"
                        className="sh-set-link"
                        onClick={() => history(game)}
                      >
                        History
                      </button>
                    ) : (
                      <Button
                        variant="secondary"
                        busy={busyRow}
                        busyLabel="Backing up…"
                        disabled={!entry?.active || running.has(game.id)}
                        title={
                          running.has(game.id)
                            ? `Close ${game.title} first`
                            : undefined
                        }
                        onClick={() => backup.mutate(game)}
                      >
                        Back up now
                      </Button>
                    )}
                  </span>
                </div>
              )
            })}
          </div>
        )}
        {games.hasNextPage ? (
          <div className="sh-set-actions">
            <Button
              variant="ghost"
              busy={games.isFetchingNextPage}
              busyLabel="Loading…"
              onClick={() => void games.fetchNextPage()}
            >
              Show more
            </Button>
          </div>
        ) : null}
        <p className="sh-set-note">
          Games whose save location SHADOW HUB doesn’t know yet aren’t listed:
          open one and choose <i>Set location…</i>.
        </p>
        {backup.error || backupAll.error ? (
          <p className="sh-set-error" role="alert">
            {saveError(backup.error ?? backupAll.error)}
          </p>
        ) : null}
      </section>

      <SettingsSection title="Automatic backup">
        <SettingRow
          id="backup-after-playing"
          title="Back up after playing"
          description="A copy is made each time a game closes."
        >
          <Toggle
            label="Back up after playing"
            describedBy="backup-after-playing-desc"
            checked={data.settings.autoBackup}
            disabled={settings.isPending}
            onChange={(on) =>
              settings.mutate({ ...data.settings, autoBackup: on })
            }
          />
        </SettingRow>
        <SettingRow
          title="Copies kept per game"
          description="Oldest removed first; kept copies and safety copies always stay."
        >
          <Segmented
            label="Copies kept per game"
            value={
              KEEP.some(([id]) => Number(id) === data.settings.keepLatest)
                ? String(data.settings.keepLatest)
                : '1000'
            }
            options={KEEP}
            disabled={settings.isPending}
            onChange={(value) =>
              settings.mutate({ ...data.settings, keepLatest: Number(value) })
            }
          />
        </SettingRow>
      </SettingsSection>
      {settings.error ? (
        <p className="sh-set-error" role="alert">
          {saveError(settings.error)}
        </p>
      ) : null}

      <details
        className="sh-set-more"
        open={advanced}
        onToggle={(event) => setAdvanced(event.currentTarget.open)}
      >
        <summary>Save locations, daily copies and a size limit</summary>
        <SaveManagement />
      </details>
    </>
  )
}

/** Settings › Saves & backups › one game's save history (Batch F2). */
export function SaveHistoryPage({ gameId }: { gameId: string }) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const profile = useProfileState()
  const view = useSavesView(gameId)
  const launches = useLaunchStatuses()
  const running = (launches.data ?? []).some(
    (s) => s.state === 'running' && s.gameId === gameId,
  )
  const [restoring, setRestoring] = useState<SaveSnapshot | null>(null)
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['saves'] })
    void queryClient.invalidateQueries({ queryKey: ['library'] })
  }
  const title = view.data?.gameTitles[gameId] ?? 'This game'
  const profiles = view.data?.profiles ?? []
  const active = profiles.find((p) => p.profile.active)
  const copies = profiles
    .flatMap((p) => p.history)
    .filter((s) => s.state !== 'pruned')
    .sort((a, b) => b.createdAt - a.createdAt)
  const bytes = profiles.reduce((sum, p) => sum + p.bytes, 0)
  const backup = useMutation({
    mutationFn: () => saveIpc.backup(active!.profile.id),
    onSuccess: () => toasts.done({ title: 'Backed up', detail: title }),
    onSettled: refresh,
  })
  const restore = useMutation({
    mutationFn: (snapshot: SaveSnapshot) => saveIpc.restore(snapshot.id),
    onSuccess: () => {
      setRestoring(null)
      toasts.done({
        title: 'Restored',
        detail: `${title} · a safety copy was made first`,
      })
    },
    onSettled: refresh,
  })
  const keep = useMutation({
    mutationFn: (snapshot: SaveSnapshot) =>
      saveIpc.pin(snapshot.id, !snapshot.pinned),
    onSettled: refresh,
  })
  const openFolder = useMutation({
    mutationFn: () => saveIpc.openFolder(active!.profile.id),
  })
  const plus = profile.kind === 'plus'

  return (
    <>
      <div className="sh-hist__head">
        <div>
          <h1 className="sh-settings__title">{title} · save history</h1>
          <p className="sh-hist__meta">
            {copies.length} {copies.length === 1 ? 'copy' : 'copies'} on this PC
            · {formatBytes(bytes)}
          </p>
        </div>
        <span className="sh-set-buttons">
          <Button
            variant="secondary"
            busy={backup.isPending}
            busyLabel="Backing up…"
            disabled={!active || running}
            title={running ? `Close ${title} first` : undefined}
            onClick={() => backup.mutate()}
          >
            Back up now
          </Button>
          <Button
            variant="ghost"
            disabled={!active}
            onClick={() => openFolder.mutate()}
          >
            Open save folder
          </Button>
          <Button
            variant="ghost"
            onClick={() =>
              void navigate({ to: '/settings', search: { page: 'saves' } })
            }
          >
            ‹ All games
          </Button>
        </span>
      </div>
      {view.isError || openFolder.isError ? (
        <p className="sh-set-error" role="alert">
          {saveError(view.error ?? openFolder.error)}
        </p>
      ) : null}

      <section className="sh-set-sec" aria-labelledby="hist-copies">
        <h2 className="sh-set-sec__label" id="hist-copies">
          Copies
        </h2>
        {copies.length === 0 ? (
          <div className="sh-set-grp sh-glist--empty">
            <p>No copies yet. Back up now makes the first one.</p>
          </div>
        ) : (
          <ol className="sh-tl" aria-label={`${title} copies`}>
            {copies.map((snapshot, index) => (
              <li
                key={snapshot.id}
                className={cn(
                  'sh-sn',
                  index === 0 && 'sh-sn--current',
                  snapshot.pinned && 'sh-sn--kept',
                )}
              >
                <span className="sh-sn__text">
                  <span className="sh-sn__t">{when(snapshot.createdAt)}</span>
                  <span className="sh-sn__d">
                    {snapshot.pinned
                      ? 'Kept · never removed automatically · '
                      : ''}
                    {REASON[snapshot.reason] ?? snapshot.reason}
                  </span>
                </span>
                <span className="sh-sn__r">
                  <span className="sh-glist__muted">
                    {formatBytes(snapshot.totalBytes)}
                  </span>
                  {index === 0 ? (
                    <span className="sh-set-chip">CURRENT</span>
                  ) : (
                    <button
                      type="button"
                      className="sh-set-link"
                      disabled={running || !active}
                      onClick={() => setRestoring(snapshot)}
                    >
                      Restore…
                    </button>
                  )}
                  <button
                    type="button"
                    className="sh-set-link"
                    aria-pressed={snapshot.pinned}
                    onClick={() => keep.mutate(snapshot)}
                  >
                    {snapshot.pinned ? 'Kept' : 'Keep'}
                  </button>
                </span>
              </li>
            ))}
          </ol>
        )}
        <p className="sh-set-note">
          Restoring always makes a safety copy of your current save first, so a
          restore can be undone.
          {running ? ` Close ${title} to restore.` : ''}
        </p>
        {restore.error || keep.error ? (
          <p className="sh-set-error" role="alert">
            {saveError(restore.error ?? keep.error)}
          </p>
        ) : null}
      </section>

      <section className="sh-set-sec" aria-labelledby="hist-points">
        <h2 className="sh-set-sec__label" id="hist-points">
          Restore points · Cloud Plus
        </h2>
        {plus ? (
          <RestorePoints gameId={gameId} />
        ) : __BETA__ ? (
          <p className="sh-set-note">Cloud arrives after the beta.</p>
        ) : (
          <div className="sh-plus">
            <span className="sh-plus__ic" aria-hidden="true">
              ★
            </span>
            <span className="sh-plus__text">
              <span className="sh-plus__t">
                Pin up to 10 moments per game, kept in Cloud forever
              </span>
              <span className="sh-plus__d">
                Normal copies rotate out. Restore points never do, and you can
                restore them on any PC. 200 per account.
              </span>
            </span>
            <span className="sh-plus__actions">
              <Button
                variant="secondary"
                onClick={() =>
                  void navigate({ to: '/settings', search: { page: 'plans' } })
                }
              >
                See plans
              </Button>
              <span className="sh-plus__why">
                {profile.kind === 'cloud'
                  ? 'You’re on Cloud. Plus adds restore points, longer history and early access.'
                  : 'Restore points are part of Cloud Plus.'}
              </span>
            </span>
          </div>
        )}
      </section>

      {restoring ? (
        <ModalDialog
          open
          title={`Restore ${title} to ${when(restoring.createdAt)}?`}
          description="A safety copy of your current save is made first, so you can undo this. Close the game before restoring."
          onCancel={() => setRestoring(null)}
          actions={
            <>
              <Button
                variant="ghost"
                data-safe-choice
                onClick={() => setRestoring(null)}
              >
                Cancel
              </Button>
              <Button
                variant="primary"
                busy={restore.isPending}
                busyLabel="Restoring…"
                onClick={() => restore.mutate(restoring)}
              >
                Restore
              </Button>
            </>
          }
        />
      ) : null}
    </>
  )
}
