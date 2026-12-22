import { useState } from 'react'
import { BackupShield } from '@/components/feedback/backup-shield'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { Button } from '@/components/feedback/button'
import { ModalDialog } from '@/components/feedback/modal-dialog'
import {
  addedByYou,
  formatPlaytime,
  gamesOf,
  storeLabel,
  unlinked,
} from '@/components/library/game-text'
import { toasts } from '@/features/feedback/toast-queue'
import { ago, useProfileState } from '@/features/shell/shell-data'
import type { LibraryItem } from '@/lib/ipc'
import { manualIpc } from '@/lib/manual-ipc'
import {
  samePath,
  saveError,
  saveIpc,
  type SaveCandidate,
} from '@/lib/save-ipc'
import { cn } from '@/lib/utils'
import {
  formatBytes,
  useAchievements,
  useSaveSummary,
  type GameFacts,
  usePlayers,
} from './details-data'
import './details.css'

function useOpenTab(gameId: string) {
  const navigate = useNavigate()
  return (tab: 'saves' | 'achievements' | 'news' | 'overview') =>
    void navigate({
      to: '/game/$gameId',
      params: { gameId },
      search: tab === 'overview' ? {} : { tab },
    })
}

/**
 * Saves card per account state (States.html): signed out, free, Cloud and offline. Free accounts
 * see one honest "See plans"; a conflict shows in problems colour with one way to resolve it.
 */
export function SavesCard({
  game,
  compact = false,
}: {
  game: LibraryItem
  compact?: boolean
}) {
  const saves = useSaveSummary(game.id)
  const profile = useProfileState()
  const openTab = useOpenTab(game.id)
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const backup = useMutation({
    mutationFn: () => saveIpc.backup(saves.activeProfile!.id),
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: ['saves'] })
      void queryClient.invalidateQueries({ queryKey: ['library'] })
      toasts.done({
        title: result.snapshotId ? 'Saves backed up' : 'Saves unchanged',
        detail: game.title,
      })
    },
  })

  if (saves.isPending)
    return <section className="sh-card" aria-label="Saves" aria-busy="true" />

  let dot: 'saves' | 'off' | 'problems' = 'saves'
  let title: string
  let line: string
  if (saves.conflict) {
    dot = 'problems'
    title = 'Save conflict'
    line = 'This PC and Cloud have different saves. Choose which to keep.'
  } else if (saves.profiles.length === 0) {
    dot = 'off'
    title = 'No save backups yet'
    line = 'Set where this game keeps its saves to start backing them up.'
  } else if (saves.lastBackupAt === null) {
    dot = 'off'
    title = 'Not backed up yet'
    line = 'Back up now to keep a copy on this PC.'
  } else if (
    (profile.kind === 'cloud' || profile.kind === 'plus') &&
    saves.lastSyncAt !== null
  ) {
    title = `Synced to Cloud · ${ago(saves.lastSyncAt)}`
    line = `${saves.snapshotCount} ${saves.snapshotCount === 1 ? 'snapshot' : 'snapshots'} · backed up on this PC ${ago(saves.lastBackupAt)}`
  } else if (profile.kind === 'offline') {
    title = 'Backed up on this PC · uploads paused'
    line = 'Uploads resume when you’re back online. Nothing is lost.'
  } else {
    title = `Backed up on this PC · ${ago(saves.lastBackupAt)}`
    line =
      profile.kind === 'free'
        ? 'Cloud would keep these on your other PCs too.'
        : `${saves.snapshotCount} ${saves.snapshotCount === 1 ? 'snapshot' : 'snapshots'} · ${formatBytes(saves.bytes)}`
  }

  return (
    <section
      className={cn('sh-card', compact && 'sh-card--compact')}
      aria-labelledby={`saves-${game.id}`}
      data-saves-pulse
    >
      <div className="sh-card__head">
        <span className="sh-card__label">SAVES</span>
        {saves.lastBackupAt !== null ? <BackupShield /> : null}
      </div>
      <div className="sh-card__value" id={`saves-${game.id}`}>
        <span
          className={`sh-status-dot sh-status-dot--${dot}`}
          aria-hidden="true"
        />
        {title}
      </div>
      <p className="sh-card__text" data-copies>
        {line}
      </p>
      {saves.sizeSkip ? (
        <p className="sh-card__text sh-card__warn" role="status">
          The last backup was skipped: these saves are{' '}
          {formatBytes(saves.sizeSkip.sizeBytes)}, over the{' '}
          {formatBytes(saves.sizeSkip.limitBytes)} limit per game.{' '}
          <button
            type="button"
            className="sh-link"
            onClick={() =>
              void navigate({ to: '/settings', search: { page: 'saves' } })
            }
          >
            Change the limit
          </button>
        </p>
      ) : null}
      {!compact && saves.activeProfile && saves.activeRoot ? (
        <SaveFolder
          game={game}
          profileId={saves.activeProfile.id}
          profileName={saves.activeProfile.name}
          autoBackup={saves.activeProfile.autoBackup}
          path={saves.activeRoot.path}
        />
      ) : null}
      {backup.isError ? (
        <p className="sh-card__text sh-card__warn" role="alert">
          {saveError(backup.error)}
        </p>
      ) : null}
      <div className="sh-card__actions">
        {saves.conflict ? (
          <Button variant="secondary" onClick={() => openTab('saves')}>
            Resolve…
          </Button>
        ) : saves.activeProfile ? (
          <Button
            variant="secondary"
            busy={backup.isPending}
            busyLabel="Backing up…"
            onClick={() => backup.mutate()}
          >
            Back up now
          </Button>
        ) : (
          <>
            <Button variant="secondary" onClick={() => openTab('saves')}>
              Set up backups
            </Button>
            <SetSaveLocation game={game} />
          </>
        )}
        {saves.lastBackupAt !== null && !saves.conflict ? (
          compact ? null : (
            <button
              type="button"
              className="sh-link"
              onClick={() => openTab('saves')}
            >
              Restore…
            </button>
          )
        ) : null}
        {saves.lastBackupAt !== null && !saves.conflict ? (
          profile.kind === 'free' ? (
            <button
              type="button"
              className="sh-link"
              onClick={() =>
                void navigate({ to: '/settings', search: { page: 'plans' } })
              }
            >
              See plans
            </button>
          ) : (
            <button
              type="button"
              className="sh-link"
              onClick={() => openTab('saves')}
            >
              History
            </button>
          )
        ) : null}
      </div>
    </section>
  )
}

/** Achievements and time to beat (D30: IGDB, labelled; the rows hide when there is no data). */
export function ProgressCard({
  game,
  facts,
}: {
  game: LibraryItem
  facts: GameFacts
}) {
  const achievements = useAchievements(game.id)
  const data = achievements.data
  const store = storeLabel(game) ?? 'this store'
  const completion = facts.completion
  return (
    <section className="sh-card" aria-label="Progress">
      <div className="sh-card__head">
        <span className="sh-card__label">ACHIEVEMENTS</span>
        {data && data.total > 0 ? (
          <span className="sh-card__count">
            {data.unlocked} / {data.total}
          </span>
        ) : null}
      </div>
      {data && data.total > 0 ? (
        <div
          className="sh-meter"
          role="meter"
          aria-label="Achievements unlocked"
          aria-valuemin={0}
          aria-valuemax={data.total}
          aria-valuenow={data.unlocked}
        >
          <div style={{ width: `${(data.unlocked / data.total) * 100}%` }} />
        </div>
      ) : addedByYou(game) ? (
        <EmptyLine
          title="No achievements yet"
          text="Match it to its Steam game, or make your own, in the Achievements tab."
        />
      ) : data && data.providers.length === 0 ? (
        <EmptyLine
          title={`Not available for ${gamesOf(store)} yet`}
          text="Your progress is still saved in the game itself."
        />
      ) : data?.sync?.lastSuccessAt ? (
        <EmptyLine
          title="This game has no achievements"
          text={`${data.providerName ?? store} lists none for ${game.title}.`}
        />
      ) : data?.sync?.errorMessage ? (
        <EmptyLine
          title="No achievements to show"
          text={data.sync.errorMessage}
        />
      ) : (
        <EmptyLine
          title="No achievements loaded yet"
          text="Load them from the Achievements tab."
        />
      )}
      {completion?.mainMinutes ? (
        <>
          <div className="sh-card__head sh-card__head--spaced">
            <span className="sh-card__label">MAIN STORY</span>
            <span className="sh-card__count">
              avg {formatPlaytime(completion.mainMinutes * 60_000)}
            </span>
          </div>
          <p className="sh-card__meta">
            {[
              completion.extrasMinutes
                ? `Main + extras ${formatPlaytime(completion.extrasMinutes * 60_000)}`
                : null,
              completion.completionistMinutes
                ? `Completionist ${formatPlaytime(completion.completionistMinutes * 60_000)}`
                : null,
              `Time to beat · ${completion.source}`,
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
        </>
      ) : null}
    </section>
  )
}

export function EmptyLine({ title, text }: { title: string; text: string }) {
  return (
    <div className="sh-empty-line">
      <strong>{title}</strong>
      <span>{text}</span>
    </div>
  )
}

/** Information: rows from optional data disappear instead of showing a blank (Batch C). */
export function InformationCard({
  game,
  facts,
  controller = null,
}: {
  game: LibraryItem
  facts: GameFacts
  /** What the store says about controller support, when it says. */
  controller?: 'full' | 'partial' | null
}) {
  // A game no store manages: what SHADOW HUB itself knows, never a "Refresh metadata" hint.
  const own = unlinked(game)
  const players = usePlayers(game.id)
  const added = useQuery({
    queryKey: ['manual', 'facts', game.id],
    queryFn: () => manualIpc.addedFacts(game.id),
    enabled: own,
    retry: false,
  })
  const rows: [string, string][] = []
  if (facts.developers.length)
    rows.push(['Developer', facts.developers.join(', ')])
  if (facts.publishers.length)
    rows.push(['Publisher', facts.publishers.join(', ')])
  if (facts.releaseDate)
    rows.push(['Release date', longDate(facts.releaseDate)])
  else if (facts.releaseText) rows.push(['Release date', facts.releaseText])
  if (facts.genres.length) rows.push(['Genre', facts.genres.join(', ')])
  if (players.data)
    rows.push(['Playing now', `${players.data.toLocaleString()} on Steam`])
  if (controller)
    rows.push([
      'Controller',
      controller === 'full' ? 'Full support' : 'Partial support',
    ])
  if (own) {
    if (added.data) rows.push(['Added', longDate(new Date(added.data.addedAt))])
    if (added.data?.folder) rows.push(['Program folder', added.data.folder])
    if (game.playedMs) rows.push(['Play time', formatPlaytime(game.playedMs)])
    if (game.lastPlayedAt) rows.push(['Last played', ago(game.lastPlayedAt)])
  } else {
    if (game.lastPlayedAt) rows.push(['Last played', ago(game.lastPlayedAt)])
    if (game.playedMs) rows.push(['Play time', formatPlaytime(game.playedMs)])
  }
  return (
    <section className="sh-card" aria-labelledby={`info-${game.id}`}>
      <div className="sh-card__label" id={`info-${game.id}`}>
        INFORMATION
      </div>
      {rows.length ? (
        <dl className="sh-facts">
          {rows.map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      ) : own ? (
        added.isPending ? null : (
          <EmptyLine
            title="Nothing to show yet"
            text="Play time and when you last played show here."
          />
        )
      ) : (
        <EmptyLine
          title="No information yet"
          text="Refresh metadata to fill in the developer and release date."
        />
      )}
    </section>
  )
}

function longDate(date: Date) {
  return date.toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  })
}

/**
 * The save folder on the Saves card (Settings redesign): where the saves are, whether SHADOW HUB found it
 * or you chose it, and Change folder… / Open folder / Use automatic. Changing keeps the old folder's
 * backups; the new folder is backed up at once.
 */
function SaveFolder({
  game,
  profileId,
  profileName,
  autoBackup,
  path,
}: {
  game: LibraryItem
  profileId: string
  profileName: string
  autoBackup: boolean
  path: string
}) {
  const found = useQuery({
    queryKey: ['saves', 'discover', game.id],
    queryFn: () => saveIpc.discover(game.id, null),
    staleTime: 5 * 60_000,
    retry: false,
  })
  const candidates = (found.data ?? []).filter((c) => c.available)
  const automatic = candidates.some((c) => samePath(c.path, path))
  const suggestion = automatic ? null : (candidates[0] ?? null)
  const [error, setError] = useState<string | null>(null)
  const open = useMutation({
    mutationFn: () => saveIpc.openFolder(profileId),
    onError: (cause) => setError(saveError(cause)),
  })
  const replacing = { profileId, name: profileName, autoBackup }
  return (
    <div className="sh-card__folder">
      <div className="sh-card__text">
        Save folder ·{' '}
        {found.isPending
          ? '…'
          : automatic
            ? 'Steam’s save folder'
            : 'chosen by you'}
      </div>
      <p className="sh-card__path" title={path}>
        {path}
      </p>
      <div className="sh-card__actions">
        <SetSaveLocation game={game} replacing={replacing} />
        <button
          type="button"
          className="sh-link"
          onClick={() => {
            setError(null)
            open.mutate()
          }}
        >
          Open folder
        </button>
        {suggestion ? (
          <SetSaveLocation
            game={game}
            replacing={replacing}
            automatic={suggestion}
          />
        ) : null}
      </div>
      {error ? (
        <p className="sh-field__message sh-field__message--error" role="alert">
          <span aria-hidden="true">●</span> {error}
        </p>
      ) : null}
    </div>
  )
}

/**
 * "Set location…" for a game whose save folder isn't known, "Change folder…" for one that is, and
 * "Use Steam's save folder" for the one found there: the user confirms the folder once, then it is backed
 * up like any other game's saves. The folder it replaces stops being backed up; its copies stay.
 */
export function SetSaveLocation({
  game,
  replacing,
  automatic,
}: {
  game: LibraryItem
  replacing?: { profileId: string; name: string; autoBackup: boolean }
  automatic?: SaveCandidate
}) {
  const queryClient = useQueryClient()
  const [folder, setFolder] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const pick = async () => {
    if (automatic) {
      setError(null)
      setFolder(automatic.path)
      return
    }
    const chosen = await manualIpc
      .pickFolder(`Choose where ${game.title} keeps its saves`)
      .catch(() => null)
    if (chosen) {
      setError(null)
      setFolder(chosen)
    }
  }
  const save = useMutation({
    mutationFn: async (path: string) => {
      const profileId = await saveIpc.create(
        game.id,
        automatic?.profile.trim() ? automatic.profile.slice(0, 80) : 'Saves',
        [
          {
            path,
            filters: automatic?.filters ?? {
              extensions: [],
              include: [],
              exclude: [],
            },
          },
        ],
      )
      if (replacing)
        await saveIpc.configure(
          replacing.profileId,
          replacing.name,
          false,
          replacing.autoBackup,
          false,
        )
      return saveIpc.backup(profileId)
    },
    onSuccess: () => {
      setFolder(null)
      toasts.done({ title: 'Save folder set · backed up', detail: game.title })
    },
    onError: (cause) => setError(saveError(cause)),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ['saves'] })
      void queryClient.invalidateQueries({ queryKey: ['library'] })
    },
  })
  return (
    <>
      {replacing ? (
        <button type="button" className="sh-link" onClick={() => void pick()}>
          {automatic ? 'Use Steam’s save folder' : 'Change folder…'}
        </button>
      ) : (
        <Button variant="ghost" onClick={() => void pick()}>
          Set location…
        </Button>
      )}
      {folder ? (
        <ModalDialog
          open
          title={`Back up this folder for ${game.title}?`}
          description={
            replacing
              ? 'Everything in it is copied into SHADOW HUB’s backups now and after you play. Nothing in the folder is changed. Copies of the old folder stay in History.'
              : "Everything in it is copied into SHADOW HUB's backups now and after you play. Nothing in the folder is changed."
          }
          onCancel={() => setFolder(null)}
          actions={
            <>
              <Button
                variant="ghost"
                data-safe-choice
                onClick={() => setFolder(null)}
              >
                Cancel
              </Button>
              <Button
                variant="primary"
                busy={save.isPending}
                busyLabel="Backing up…"
                onClick={() => save.mutate(folder)}
              >
                Back up this folder
              </Button>
            </>
          }
        >
          <p className="sh-card__path" title={folder}>
            {folder}
          </p>
          {error ? (
            <p
              className="sh-field__message sh-field__message--error"
              role="alert"
            >
              <span aria-hidden="true">●</span> {error}
            </p>
          ) : null}
        </ModalDialog>
      ) : null}
    </>
  )
}
