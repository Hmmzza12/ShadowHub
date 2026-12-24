import { useEffect, useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useAppearance } from '@/features/appearance/appearance-context'
import { ArtFallback } from '@/components/library/game-art'
import { useGame } from '@/features/details/details-data'
import { formatBytes } from '@/features/details/details-data'
import { toasts } from '@/features/feedback/toast-queue'
import { ago, useProfileState } from '@/features/shell/shell-data'
import { useGamesWithoutFolder } from '@/features/saves/missing-folders'
import { cloudIpc } from '@/lib/cloud-ipc'
import { saveError, saveIpc, type SaveSnapshot } from '@/lib/save-ipc'
import { CachedArtwork } from '@/features/library/cached-artwork'
import {
  FAVORITE_HINT,
  PAGES_HINT,
  SEARCH_HINT,
  useArt,
  useFocusWithin,
} from './tv-data'
import { tvModal } from './tv-modal-store'
import { TvHints } from './tv-hints'
import './tv.css'

function reasonLabel(snapshot: SaveSnapshot) {
  if (snapshot.reason === 'post_session') return 'After playing · automatic'
  if (snapshot.reason === 'pre_restore') return 'Safety copy before a restore'
  if (snapshot.reason === 'manual') return 'Backed up by you'
  if (snapshot.reason === 'external') return 'Changed outside SHADOW HUB'
  return 'Backup'
}

function when(at: number) {
  const date = new Date(at)
  const today = new Date()
  const time = date.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  })
  if (date.toDateString() === today.toDateString()) return `Today, ${time}`
  const yesterday = new Date(today.getTime() - 86_400_000)
  if (date.toDateString() === yesterday.toDateString())
    return `Yesterday, ${time}`
  return `${date.toLocaleDateString([], { weekday: 'short' })}, ${time}`
}

/** D5 saves: games with saves, and the selected game's snapshots as a timeline. */
export function TvSaves() {
  const queryClient = useQueryClient()
  const { appearance } = useAppearance()
  const aurora = appearance.resolvedThemeId === 'aurora'
  const studio = appearance.resolvedThemeId === 'studio'
  const profile = useProfileState()
  const view = useQuery({
    queryKey: ['saves', 'view', 'all'],
    queryFn: () => saveIpc.view(null),
    retry: false,
  })
  const cloud = useQuery({
    queryKey: ['cloud', 'view'],
    queryFn: cloudIpc.view,
    retry: false,
    staleTime: 30_000,
  })
  const missing = useGamesWithoutFolder()
  const [selected, setSelected] = useState<string | null>(null)
  const onSnapshot = useFocusWithin('.tv-saves__timeline')

  const games = useMemo(() => {
    const byGame = new Map<
      string,
      {
        gameId: string
        title: string
        profileId: string
        snapshots: SaveSnapshot[]
        bytes: number
      }
    >()
    for (const entry of view.data?.profiles ?? []) {
      const gameId = entry.profile.gameId
      const current = byGame.get(gameId) ?? {
        gameId,
        title: view.data?.gameTitles[gameId] ?? 'A game',
        profileId: entry.profile.id,
        snapshots: [],
        bytes: 0,
      }
      current.snapshots.push(
        ...entry.history.filter((s) => s.state === 'available'),
      )
      current.bytes += entry.bytes
      byGame.set(gameId, current)
    }
    return [...byGame.values()]
      .map((game) => ({
        ...game,
        snapshots: game.snapshots.sort((a, b) => b.createdAt - a.createdAt),
      }))
      .sort(
        (a, b) =>
          (b.snapshots[0]?.createdAt ?? 0) - (a.snapshots[0]?.createdAt ?? 0),
      )
  }, [view.data])

  const state = (profileId: string, gameId: string) => {
    if (missing.has(gameId))
      return { text: 'Save folder missing', problem: true, gone: true }
    const binding = cloud.data?.bindings.find((b) => b.profileId === profileId)
    if (binding?.state === 'conflict')
      return { text: 'Save conflict', problem: true, gone: false }
    if (binding?.enabled && binding.state === 'synced')
      return {
        text: binding.lastSync
          ? `Cloud synced ${ago(binding.lastSync)}`
          : 'Cloud synced',
        problem: false,
        gone: false,
      }
    return null
  }
  const current = games.find((game) => game.gameId === selected) ?? games[0]
  const currentState = current ? state(current.profileId, current.gameId) : null
  const refresh = () =>
    void queryClient.invalidateQueries({ queryKey: ['saves'] })
  const backup = useMutation({
    mutationFn: () => saveIpc.backup(current!.profileId),
    onSuccess: (result) => {
      refresh()
      toasts.done({
        title: result.snapshotId ? 'Backup complete' : 'Saves unchanged',
        detail: current!.title,
      })
    },
    onError: (error) =>
      toasts.done({
        kind: 'error',
        title: 'Not backed up',
        detail: saveError(error),
      }),
  })
  const pin = useMutation({
    mutationFn: (snapshot: SaveSnapshot) =>
      saveIpc.pin(snapshot.id, !snapshot.pinned),
    onSettled: refresh,
  })
  const restore = useMutation({
    mutationFn: (snapshot: SaveSnapshot) => saveIpc.restore(snapshot.id),
    onSuccess: () => {
      refresh()
      toasts.done({ title: 'Save restored', detail: current?.title ?? '' })
    },
    onError: (error) =>
      toasts.done({
        kind: 'error',
        title: 'The restore didn’t finish',
        detail: saveError(error),
      }),
  })
  // Restoring is asked in a Shadow Mode modal that starts on Cancel.
  const askRestore = async (snapshot: SaveSnapshot) => {
    const answer = await tvModal.ask({
      icon: { glyph: '↺', tone: 'info' },
      title: `Restore ${when(snapshot.createdAt)}?`,
      body: 'A safety copy of your current save is made first, so you can undo this.',
      buttons: [
        { id: 'cancel', label: 'Cancel', safe: true },
        { id: 'restore', label: 'Restore', tone: 'primary' },
      ],
    })
    if (answer === 'restore') restore.mutate(snapshot)
  }

  // X backs up, Y keeps the focused copy.
  useEffect(() => {
    const onAction = (event: Event) => {
      const action = (event as CustomEvent).detail
      if (action === 'options' && current) {
        event.preventDefault()
        backup.mutate()
      } else if (action === 'favorite') {
        const id = (document.activeElement as HTMLElement | null)?.dataset
          .snapshotId
        const snapshot = current?.snapshots.find((s) => s.id === id)
        if (!snapshot) return
        event.preventDefault()
        pin.mutate(snapshot)
      }
    }
    window.addEventListener('tv-action', onAction)
    return () => {
      window.removeEventListener('tv-action', onAction)
    }
  })

  if (view.isSuccess && !games.length)
    return (
      <section className="tv-screen" aria-label="Saves">
        <div className="tv-empty" data-focus-default tabIndex={0}>
          <span className="tv-empty__icon" aria-hidden="true">
            ⟲
          </span>
          <h1>No save backups yet</h1>
          <p>
            Set up backups for a game on the desktop, under Saves. They show
            here once they exist.
          </p>
        </div>
        <TvHints
          hints={[SEARCH_HINT, PAGES_HINT, { action: 'back', label: 'Back' }]}
        />
      </section>
    )

  const freeNote = profile.kind === 'local' || profile.kind === 'free'
  return (
    <section
      className={
        aurora
          ? 'tv-screen tv-saves tv-saves--timeline'
          : studio
            ? 'tv-screen tv-saves tv-saves--studio'
            : 'tv-screen tv-saves'
      }
      aria-label="Saves"
    >
      {aurora && current ? <SavesBand gameId={current.gameId} /> : null}
      <div
        className="tv-saves__games"
        role="list"
        aria-label="Games with saves"
      >
        <div className="tv-menu-group__label">GAMES WITH SAVES</div>
        {games.map((game, index) => {
          const status = state(game.profileId, game.gameId)
          return (
            <button
              key={game.gameId}
              type="button"
              role="listitem"
              className="tv-collection"
              data-game-id={game.gameId}
              aria-current={
                game.gameId === current?.gameId ? 'true' : undefined
              }
              data-focus-default={index === 0 || undefined}
              onFocus={() => setSelected(game.gameId)}
              onClick={() =>
                document
                  .querySelector<HTMLElement>(
                    '.tv-saves__timeline [data-snapshot-id]',
                  )
                  ?.focus()
              }
            >
              <span className="tv-collection__name">{game.title}</span>
              <span
                className={
                  status?.problem
                    ? 'tv-collection__count tv-collection__count--problem'
                    : 'tv-collection__count'
                }
              >
                {status?.text ??
                  (game.snapshots[0]
                    ? `Backed up ${ago(game.snapshots[0].createdAt)}`
                    : 'Not backed up yet')}
              </span>
            </button>
          )
        })}
      </div>
      {current ? (
        <div className="tv-saves__detail">
          {studio ? (
            <StudioSavesHead gameId={current.gameId} title={current.title} />
          ) : (
            <div className="tv-saves__title">{current.title}</div>
          )}
          <div className="tv-hero-meta">
            {current.snapshots.length}{' '}
            {current.snapshots.length === 1 ? 'copy' : 'copies'} ·{' '}
            {formatBytes(current.bytes)} on this PC
            {currentState ? ` · ${currentState.text}` : ''}
          </div>
          {currentState?.gone ? (
            <div className="tv-sheet__warning" role="status">
              <b>The save folder of {current.title} can’t be found.</b> Its
              copies are kept. Connect its drive, or choose where the saves are
              now on the desktop, in the game’s Saves.
            </div>
          ) : currentState?.problem ? (
            <div className="tv-sheet__warning" role="status">
              <b>{current.title} has a save conflict.</b> This PC and Cloud both
              changed it. Nothing is lost until you choose, on the desktop in
              the game’s Saves.
            </div>
          ) : null}
          {freeNote ? (
            <p className="tv-saves__note">
              {__BETA__
                ? 'Backed up on this PC. Cloud arrives after the beta.'
                : 'Backed up on this PC. Cloud keeps your saves on the PCs you sign in to. Plans are on the desktop, in Plans & billing.'}
            </p>
          ) : null}
          <div className="tv-collections__actions">
            <button
              type="button"
              className="tv-button"
              disabled={backup.isPending}
              onClick={() => backup.mutate()}
            >
              {backup.isPending ? 'Backing up…' : 'Back up now'}
            </button>
          </div>
          <ol className="tv-saves__timeline">
            {current.snapshots.slice(0, 12).map((snapshot, index) => (
              <li key={snapshot.id}>
                <button
                  type="button"
                  className="tv-snapshot"
                  data-snapshot-id={snapshot.id}
                  onClick={() => void askRestore(snapshot)}
                >
                  <span className="tv-snapshot__when">
                    {when(snapshot.createdAt)}
                  </span>
                  <span className="tv-snapshot__reason">
                    {snapshot.pinned ? '★ Kept · ' : ''}
                    {reasonLabel(snapshot)}
                    {index === 0 ? ' · Latest' : ''}
                  </span>
                  <span className="tv-snapshot__size">
                    {formatBytes(snapshot.totalBytes)}
                  </span>
                </button>
              </li>
            ))}
          </ol>
          <p className="tv-saves__note">
            A on a copy: restore it. A safety copy of your current save is made
            first, so a restore can be undone.
          </p>
        </div>
      ) : null}
      <TvHints
        hints={
          onSnapshot
            ? [
                { action: 'confirm', label: 'Restore…' },
                { action: 'favorite', label: 'Keep' },
                { action: 'options', label: 'Back up now' },
                SEARCH_HINT,
                PAGES_HINT,
                { action: 'back', label: 'Back' },
              ]
            : [
                { action: 'confirm', label: 'Copies' },
                FAVORITE_HINT,
                { action: 'options', label: 'Back up now' },
                SEARCH_HINT,
                PAGES_HINT,
                { action: 'back', label: 'Back' },
              ]
        }
      />
    </section>
  )
}

/** Studio (STV4): the game's small cover, "SAVES" and its name above the list of copies. */
function StudioSavesHead({ gameId, title }: { gameId: string; title: string }) {
  const game = useGame(gameId)
  return (
    <div className="tv-saves__head">
      <span className="tv-saves__art" aria-hidden="true">
        <CachedArtwork
          id={game.data?.coverId}
          alt=""
          className="tv-cover__image"
          fallback={
            <ArtFallback
              title={title}
              heroId={game.data?.heroId}
              logoId={game.data?.logoId}
            />
          }
        />
      </span>
      <div>
        <div className="tv-saves__eyebrow">SAVES</div>
        <div className="tv-saves__title">{title}</div>
      </div>
    </div>
  )
}

/** Aurora (D5): the selected game's art across the top, under a dark scrim. */
function SavesBand({ gameId }: { gameId: string }) {
  const hero = useArt(gameId, 'hero')
  return (
    <div className="tv-saves__band" aria-hidden="true">
      {hero ? (
        <CachedArtwork id={hero} alt="" className="tv-saves__band-image" />
      ) : null}
    </div>
  )
}
