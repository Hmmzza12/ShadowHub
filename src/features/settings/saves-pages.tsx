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
import { formatBytes } from '@/features/details/details-data'
import { toasts } from '@/features/feedback/toast-queue'
import { useLaunchStatuses } from '@/features/library/library-data'
import { ago, useProfileState } from '@/features/shell/shell-data'
import { RestorePoints } from '@/features/cloud/restore-points'
import { useGamesWithoutFolder } from '@/features/saves/missing-folders'
import { appIpc } from '@/lib/app-ipc'
import { libraryIpc } from '@/lib/ipc'
import {
  saveError,
  saveIpc,
  type SaveProfileView,
  type SaveSettings,
  type SaveSnapshot,
  type SaveView,
} from '@/lib/save-ipc'
import { cn } from '@/lib/utils'
import {
  Segmented,
  SettingRow,
  SettingsSection,
  Toggle,
} from './settings-controls'
import { SaveProfiles } from './save-rules'
import { SaveSuggestionsDialog } from '@/features/library/save-suggestions'
import { useSaveSuggestions } from '@/features/library/save-suggestions-data'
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

/** Settings › Saves & backups (Settings redesign): summary, backup settings, where save locations went. */
export function SavesPage() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const missing = useGamesWithoutFolder()
  const view = useSavesView(null)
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
  const backupAll = useMutation({
    mutationFn: async () => {
      let made = 0
      let skipped = 0
      for (const [gameId, entry] of perGame) {
        if (!entry.active || running.has(gameId)) continue
        try {
          await saveIpc.backup(entry.active)
          made += 1
        } catch (error) {
          // Over the size limit per game: the game's Saves card says why; the others go on.
          if (String(error) !== 'save_game_cap_reached') throw error
          skipped += 1
        }
      }
      return { made, skipped }
    },
    onSuccess: ({ made, skipped }) =>
      toasts.done({
        title: 'Backed up',
        detail: `${made} ${made === 1 ? 'game' : 'games'}${skipped ? ` · ${skipped} over the size limit` : ''}`,
      }),
    onSettled: refresh,
  })
  const settings = useMutation({
    mutationFn: (next: SaveSettings) => saveIpc.settings(next),
    onSettled: refresh,
  })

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
  const gone = [...perGame.keys()].filter((id) => missing.has(id)).length
  const protectedGames = [...perGame].filter(
    ([id, g]) => g.last && !missing.has(id),
  ).length
  const waiting = withLocation - protectedGames - gone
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
  const skips = data.sizeSkips ?? []
  const current = data.settings
  const change = (next: Partial<SaveSettings>) =>
    settings.mutate({ ...current, ...next })

  return (
    <>
      <div className="sh-set-sec__head sh-set-pagehead">
        <span />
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
            variant="primary"
            busy={backupAll.isPending}
            busyLabel="Backing up…"
            disabled={withLocation === 0}
            onClick={() => backupAll.mutate()}
          >
            Back up all now
          </Button>
        </span>
      </div>
      {interrupted.length ? (
        <div className="sh-alert sh-alert--warning" role="alert">
          <span>
            <b>A restore did not finish.</b> Your files are safe; check it
            before backing up again.
          </span>
          <span className="sh-alert__actions">
            <Button
              variant="secondary"
              onClick={() =>
                void navigate({
                  to: '/settings',
                  search: { page: 'save-rules' },
                })
              }
            >
              Review…
            </Button>
          </span>
        </div>
      ) : null}

      <div className="sh-sum" role="group" aria-label="Summary">
        <div className="sh-sum__card">
          <div className="sh-sum__k">PROTECTED</div>
          <div className="sh-sum__v">
            {protectedGames} {protectedGames === 1 ? 'game' : 'games'}
          </div>
          <div className="sh-sum__m">
            {withLocation === 0
              ? 'No save locations yet'
              : withLocation === protectedGames
                ? 'Every game with a save location'
                : [
                    gone
                      ? `${gone} save ${gone === 1 ? 'folder' : 'folders'} missing`
                      : null,
                    waiting ? `${waiting} not backed up yet` : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
          </div>
        </div>
        <div className="sh-sum__card">
          <div className="sh-sum__k">LAST BACKUP</div>
          <div className="sh-sum__v">
            {latest ? ago(latest[1].last!.createdAt) : 'None yet'}
          </div>
          <div className="sh-sum__m">
            {latest
              ? (data.gameTitles[latest[0]] ?? 'A game')
              : 'Play a game, or press Back up all now'}
          </div>
        </div>
        <div className="sh-sum__card">
          <div className="sh-sum__k">SPACE USED</div>
          <div className="sh-sum__v">
            {copies === 0
              ? 'Nothing yet'
              : formatBytes(data.storedBytes ?? data.totalBytes)}
          </div>
          <div className="sh-sum__m">
            {copies} {copies === 1 ? 'copy' : 'copies'} on this PC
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
              onClick={() =>
                void navigate({
                  to: '/game/$gameId',
                  params: { gameId: conflict.id },
                  search: { tab: 'saves' },
                })
              }
            >
              Resolve…
            </Button>
          </span>
        </div>
      ) : null}
      {backupAll.error ? (
        <p className="sh-set-error" role="alert">
          {saveError(backupAll.error)}
        </p>
      ) : null}

      <SettingsSection title="Backup settings">
        <SettingRow
          id="backup-after-playing"
          title="Back up after playing"
          description="A copy is made every time you quit a game."
        >
          <Toggle
            label="Back up after playing"
            describedBy="backup-after-playing-desc"
            checked={current.autoBackup}
            disabled={settings.isPending}
            onChange={(on) => change({ autoBackup: on })}
          />
        </SettingRow>
        <SettingRow
          title="Copies kept per game"
          description="The oldest copy is removed when a new one is made."
        >
          <Segmented
            label="Copies kept per game"
            value={String(current.keepLatest)}
            options={withCurrent(KEEP, current.keepLatest, String)}
            disabled={settings.isPending}
            onChange={(value) => change({ keepLatest: Number(value) })}
          />
        </SettingRow>
        <SettingRow
          title="Also keep one copy per day"
          description="Useful for going back further than your last few sessions."
        >
          <Segmented
            label="Also keep one copy per day"
            value={String(current.dailyDays)}
            options={withCurrent(DAILY, current.dailyDays, (d) => `${d} days`)}
            disabled={settings.isPending}
            onChange={(value) => change({ dailyDays: Number(value) })}
          />
        </SettingRow>
        <SettingRow
          id="game-cap"
          title="Size limit per game"
          description="Bigger saves are skipped, and the game's Saves card tells you why. Leave it empty for no limit."
        >
          <GbLimit
            // A saved value starts the field again from what is stored.
            key={String(current.gameCapBytes ?? '')}
            bytes={current.gameCapBytes ?? null}
            disabled={settings.isPending}
            label="Size limit per game in GB"
            describedBy="game-cap-desc"
            onChange={(gameCapBytes) => change({ gameCapBytes })}
          />
        </SettingRow>
        <SettingRow
          id="total-cap"
          title="Size limit for all backups"
          description="At the limit no new copies are made and SHADOW HUB tells you; the ones you have stay. Leave it empty for no limit."
        >
          <GbLimit
            key={String(current.capBytes ?? '')}
            bytes={current.capBytes}
            disabled={settings.isPending}
            label="Size limit for all backups in GB"
            describedBy="total-cap-desc"
            onChange={(capBytes) => change({ capBytes })}
          />
        </SettingRow>
      </SettingsSection>
      {settings.error ? (
        <p className="sh-set-error" role="alert">
          {saveError(settings.error)}
        </p>
      ) : null}
      {skips.length ? (
        <p className="sh-set-note" role="status">
          {skips.length === 1
            ? `${data.gameTitles[gameOf(data, skips[0]!.profileId) ?? ''] ?? 'A game'} was skipped at its last backup: its saves are over the limit.`
            : `${skips.length} games were skipped at their last backup: their saves are over the limit.`}
        </p>
      ) : null}

      <SettingsSection title="Save locations">
        <FoundSaves />
        <SettingRow
          title="Now on each game's page"
          description="Say once where each game keeps its saves: open the game, then set the folder in its Saves card. For Steam games, SHADOW HUB looks in Steam’s save folder after a library scan and lists what it finds here."
        />
        <SettingRow
          title="Save rules in JSON and approved folders"
          description={
            <>
              Moved to{' '}
              <button
                type="button"
                className="sh-set-link"
                onClick={() =>
                  void navigate({
                    to: '/settings',
                    search: { page: 'system' },
                  })
                }
              >
                Developer options
              </button>
              .
            </>
          }
        />
      </SettingsSection>
    </>
  )
}

/** Folders found after a scan that wait for a yes, and the ones put off. No row when there are none. */
function FoundSaves() {
  const { waiting, later } = useSaveSuggestions()
  const [open, setOpen] = useState(false)
  if (!waiting.length && !later.length && !open) return null
  const parts = [
    waiting.length ? `${waiting.length} to review` : null,
    later.length ? `${later.length} you said Not now to` : null,
  ].filter(Boolean)
  return (
    <>
      <SettingRow
        title="Save folders found"
        description={`${parts.join(' · ') || 'Nothing left to review'}. Nothing is backed up until you approve it.`}
      >
        <Button variant="secondary" onClick={() => setOpen(true)}>
          Review…
        </Button>
      </SettingRow>
      <SaveSuggestionsDialog
        open={open}
        withLater
        onClose={() => setOpen(false)}
      />
    </>
  )
}

const DAILY = [
  ['0', 'Off'],
  ['7', '7 days'],
  ['30', '30 days'],
  ['90', '90 days'],
] as const

/**
 * The presets, plus the stored value when it is none of them (set in an earlier version),
 * so the control shows what is really saved and never rewrites it on its own.
 */
function withCurrent(
  presets: readonly (readonly [string, string])[],
  value: number,
  label: (value: number) => string,
): readonly (readonly [string, string])[] {
  return presets.some(([id]) => Number(id) === value)
    ? presets
    : [...presets, [String(value), label(value)] as const].sort(
        (a, b) => Number(a[0]) - Number(b[0]),
      )
}

function gameOf(view: SaveView, profileId: string) {
  return view.profiles.find((p) => p.profile.id === profileId)?.profile.gameId
}

const GIB = 1024 ** 3

/** A size limit in GB; empty is no limit. Saved when the field is left or Enter is pressed. */
function GbLimit({
  bytes,
  disabled,
  label,
  describedBy,
  onChange,
}: {
  bytes: number | null
  disabled: boolean
  label: string
  describedBy: string
  onChange: (bytes: number | null) => void
}) {
  const shown =
    bytes == null ? '' : String(Math.round((bytes / GIB) * 100) / 100)
  const [text, setText] = useState(shown)
  const [problem, setProblem] = useState('')
  const commit = () => {
    const value = text.trim().replace(',', '.')
    if (value === shown) return
    if (value === '') {
      setProblem('')
      onChange(null)
      return
    }
    const gb = Number(value)
    if (!Number.isFinite(gb) || gb < 0.01 || gb > 10_000) {
      setProblem('Use a number of GB from 0.01 to 10000.')
      return
    }
    setProblem('')
    onChange(Math.round(gb * GIB))
  }
  return (
    <span className="sh-set-gb">
      <input
        className="sh-input"
        inputMode="decimal"
        aria-label={label}
        aria-describedby={describedBy}
        aria-invalid={problem ? true : undefined}
        placeholder="No limit"
        value={text}
        disabled={disabled}
        onChange={(event) => setText(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') commit()
        }}
      />
      <span aria-hidden="true">GB</span>
      {problem ? (
        <span className="sh-set-error" role="alert">
          {problem}
        </span>
      ) : null}
    </span>
  )
}

/**
 * Settings › Save rules (Developer options): each game's save profiles with the folders approved for it,
 * save definitions as JSON, and what the backups take on disk. How backups work is in Saves & backups.
 */
export function SaveRulesPage() {
  const navigate = useNavigate()
  const view = useSavesView(null)
  const open = useMutation({ mutationFn: appIpc.openDataFolder })
  const stored = view.data?.storedBytes
  return (
    <>
      <div className="sh-set-grp">
        <SettingRow
          title="Backup settings are in Saves & backups"
          description="Copies kept, daily copies and size limits. This page only holds the rules themselves."
        >
          <Button
            onClick={() =>
              void navigate({ to: '/settings', search: { page: 'saves' } })
            }
          >
            Open Saves &amp; backups
          </Button>
        </SettingRow>
      </div>
      <SettingsSection title="Save profiles" plain>
        <SaveProfiles view={view.data} problem={view.error} />
      </SettingsSection>
      <SettingsSection title="Storage">
        <SettingRow
          title="Backup files on disk"
          description={`${view.isPending ? 'Measuring…' : stored == null ? 'Not measured' : formatBytes(stored)}, unfinished copies included. They are in the data folder, under backups.`}
          extra={
            open.isError ? (
              <p className="sh-set-error" role="alert">
                The data folder could not be opened.
              </p>
            ) : undefined
          }
        >
          <Button variant="ghost" onClick={() => open.mutate()}>
            Open data folder
          </Button>
        </SettingRow>
      </SettingsSection>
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
      {view.isError || backup.isError || openFolder.isError ? (
        <p className="sh-set-error" role="alert">
          {saveError(view.error ?? backup.error ?? openFolder.error)}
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
                  ? 'You’re on Cloud. Plus adds restore points and longer history.'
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
