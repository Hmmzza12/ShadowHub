import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { Icon, type IconName } from '@/components/icons'
import { ArtFallback } from '@/components/library/game-art'
import {
  formatPlaytime,
  isInstalled,
  launchStateFor,
  minutesSince,
  storeLabel,
} from '@/components/library/game-text'
import { emitAction } from '@/features/controller/input'
import { requestCouchMode } from '@/features/couch/navigation'
import { useSaveSummary } from '@/features/details/details-data'
import { useBanner } from '@/features/feedback/banners'
import { toasts } from '@/features/feedback/toast-queue'
import { CachedArtwork } from '@/features/library/cached-artwork'
import { useLaunchStatuses, useNow } from '@/features/library/library-data'
import { showInLibrary } from '@/features/library/show-in-library'
import { ago } from '@/features/shell/shell-data'
import { LIBRARY_COUNTS_QUERY_KEY } from '@/lib/collections-ipc'
import { playIpc, type LibraryItem } from '@/lib/ipc'
import { metadataIpc } from '@/lib/metadata-ipc'
import { CollectionPicker, Sheet } from './tv-menus'
import {
  cycleLayout,
  layoutName,
  useClock,
  useSavesBadge,
  useTvGames,
  useTvSettings,
} from './tv-data'
import { TvHints } from './tv-hints'
import './tv-quick-menu.css'

/** The saves line under the title, in the saves colour, from the real backup state. */
function SavesLine({ game }: { game: LibraryItem }) {
  const saves = useSaveSummary(game.id)
  if (saves.isPending) return null
  let text: string
  let tone: 'saves' | 'problem' | 'off' = 'saves'
  if (saves.conflict) {
    text = 'Save conflict'
    tone = 'problem'
  } else if (saves.profiles.length === 0) {
    text = 'No save backups yet'
    tone = 'off'
  } else if (saves.lastBackupAt === null) {
    text = 'Not backed up yet'
    tone = 'off'
  } else if (saves.lastSyncAt !== null) {
    text = `Synced to Cloud ${ago(saves.lastSyncAt)}`
  } else {
    text = `Saves backed up ${ago(saves.lastBackupAt)}`
  }
  return (
    <div className={`tv-quick__saves tv-quick__saves--${tone}`}>
      <span className="tv-quick__dot" aria-hidden="true" />
      {text}
    </div>
  )
}

function Cover({ game }: { game: LibraryItem }) {
  return (
    <CachedArtwork
      id={game.coverId}
      alt=""
      className="tv-quick__cover-image"
      fallback={
        <ArtFallback
          title={game.title}
          heroId={game.heroId}
          logoId={game.logoId}
        />
      }
    />
  )
}

/**
 * Play, "Playing now · N min" while it runs (A does nothing) or, for a game that is not installed,
 * the hand-off to its store (D10). Focused when the menu opens.
 */
function PlayRow({
  game,
  onClose,
}: {
  game: LibraryItem
  onClose: () => void
}) {
  const navigate = useNavigate()
  const launches = useLaunchStatuses()
  const launch = launchStateFor(game.id, launches.data)
  const now = useNow(launch?.kind === 'running')
  const installed = isInstalled(game)
  const store = storeLabel(game) ?? 'its store'
  const install = useQuery({
    queryKey: ['handoff', 'install', game.id],
    queryFn: () => playIpc.handoffChoices(game.id, 'install'),
    enabled: !installed,
    retry: false,
  })
  const usable = (install.data ?? []).find((choice) => choice.available)
  const play = useMutation({
    mutationFn: async () => {
      const choices = (await playIpc.choices(game.id)).filter(
        (choice) => choice.available,
      )
      if (choices.length === 1)
        await playIpc.launch(game.id, choices[0]!.associationId)
      else
        await navigate({ to: '/tv/game/$gameId', params: { gameId: game.id } })
    },
    onSettled: onClose,
  })
  const handoff = useMutation({
    mutationFn: (associationId: string) =>
      playIpc.handoff(game.id, associationId, 'install'),
    onSettled: onClose,
  })
  let label: string
  let busy = false
  let action: (() => void) | null = null
  if (launch?.kind === 'running') {
    const minutes = minutesSince(launch.startedAt, now)
    label = `Playing now${minutes === null ? '' : ` · ${minutes} min`}`
  } else if (launch?.kind === 'starting') {
    label = 'Starting…'
  } else if (installed) {
    label = 'Play'
    action = () => play.mutate()
  } else if (usable) {
    label = `Install on ${usable.label}`
    action = () => handoff.mutate(usable.associationId)
  } else {
    label = `Install on ${store}`
    busy = install.isPending
  }
  const idle = action === null || play.isPending || handoff.isPending
  return (
    <div className="tv-quick__play">
      <button
        type="button"
        className="tv-quick__play-button"
        data-focus-default
        aria-disabled={idle || busy ? true : undefined}
        onClick={() => {
          if (!idle) action?.()
        }}
      >
        {label === 'Play' ? (
          <Icon name="play" size={22} />
        ) : launch?.kind === 'running' ? (
          <span className="tv-quick__live" aria-hidden="true" />
        ) : null}
        {label}
        {label.startsWith('Install on') && usable ? (
          <span aria-hidden="true"> ↗</span>
        ) : null}
      </button>
      {game.lastPlayedAt ? (
        <span className="tv-quick__last">
          Last played {ago(game.lastPlayedAt)}
        </span>
      ) : null}
    </div>
  )
}

/** Favorite, Collection, Saves, Details: four tiles in one row; left and right move between them. */
function Tiles({
  game,
  favorite,
  onFavorite,
  onCollection,
  onClose,
}: {
  game: LibraryItem
  favorite: boolean
  onFavorite: () => void
  onCollection: () => void
  onClose: () => void
}) {
  const navigate = useNavigate()
  const row = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const element = row.current
    if (!element) return
    const onDirection = (event: Event) => {
      const step =
        (event as CustomEvent<string>).detail === 'left'
          ? -1
          : (event as CustomEvent<string>).detail === 'right'
            ? 1
            : 0
      if (!step) return
      const tiles = [...element.querySelectorAll<HTMLElement>('button')]
      const at = tiles.indexOf(document.activeElement as HTMLElement)
      const next = tiles[at + step]
      // Moving off either end stays put rather than jumping to another row.
      event.preventDefault()
      next?.focus()
    }
    element.addEventListener('tv-direction', onDirection)
    return () => element.removeEventListener('tv-direction', onDirection)
  }, [])
  const open = (tab?: 'saves') => {
    onClose()
    void navigate({
      to: '/tv/game/$gameId',
      params: { gameId: game.id },
      search: tab ? { tab } : {},
    })
  }
  const tile = (
    icon: IconName,
    label: string,
    onSelect: () => void,
    pressed?: boolean,
  ) => (
    <button
      type="button"
      className="tv-quick__tile"
      aria-pressed={pressed}
      data-on={pressed || undefined}
      onClick={onSelect}
    >
      <Icon name={icon} size={24} />
      <span>{label}</span>
    </button>
  )
  return (
    <div className="tv-quick__tiles" ref={row} role="group" aria-label="Game">
      {tile('star', 'Favorite', onFavorite, favorite)}
      {tile('stack', 'Collection', onCollection)}
      {tile('shield', 'Saves', () => open('saves'))}
      {tile('info', 'Details', () => open())}
    </div>
  )
}

/** TV MODE: Home layout (‹ value ›, D-pad changes it), Search, TV settings, Back to desktop. */
function ModeRows({ first, onClose }: { first: boolean; onClose: () => void }) {
  const navigate = useNavigate()
  const banner = useBanner()
  const { layout, save } = useTvSettings()
  const layoutRow = useRef<HTMLButtonElement>(null)
  const change = (step: 1 | -1) =>
    void save({ tvLayout: cycleLayout(layout, step) })
  // The D-pad handler is set up once and always calls the latest `change` (the stored settings
  // it saves on top of move on after every change).
  const latest = useRef(change)
  useEffect(() => {
    latest.current = change
  })
  useEffect(() => {
    const element = layoutRow.current
    if (!element) return
    const onDirection = (event: Event) => {
      const direction = (event as CustomEvent<string>).detail
      if (direction !== 'left' && direction !== 'right') return
      event.preventDefault()
      latest.current(direction === 'left' ? -1 : 1)
    }
    element.addEventListener('tv-direction', onDirection)
    return () => element.removeEventListener('tv-direction', onDirection)
  }, [])
  const action = banner?.actions?.[0]
  const row = (
    icon: IconName,
    label: string,
    onSelect: () => void,
    detail?: string,
  ) => (
    <button type="button" className="tv-quick__row" onClick={onSelect}>
      <Icon name={icon} size={24} />
      <span className="tv-quick__row-label">{label}</span>
      {detail ? <span className="tv-quick__row-detail">{detail}</span> : null}
    </button>
  )
  return (
    <section className="tv-quick__section" aria-label="TV mode">
      <div className="tv-quick__label">TV MODE</div>
      <button
        type="button"
        ref={layoutRow}
        className="tv-quick__row"
        data-focus-default={first || undefined}
        onClick={() => change(1)}
      >
        <Icon name="grid" size={24} />
        <span className="tv-quick__row-label">Home layout</span>
        <span className="tv-quick__row-detail tv-quick__row-detail--choice">
          <span aria-hidden="true">‹</span> {layoutName(layout)}{' '}
          <span aria-hidden="true">›</span>
        </span>
      </button>
      {row('search', 'Search', () => {
        onClose()
        // After the menu has gone, so the screen behind it answers (the Store searches the Store).
        window.setTimeout(() => emitAction('search'), 0)
      })}
      {row('gear', 'TV settings', () => {
        onClose()
        void navigate({ to: '/tv/settings' })
      })}
      {row('swap', 'Back to desktop', () => {
        onClose()
        requestCouchMode(false)
      })}
      {action
        ? row(
            'cloud',
            action.label,
            () => {
              onClose()
              action.run()
            },
            banner?.title,
          )
        : null}
    </section>
  )
}

/** JUMP BACK IN: the last five played games, from real sessions; none played, nothing shown. */
function Recent({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate()
  const recent = useTvGames('recent', 5)
  const items = (recent.data?.items ?? []).filter((game) => game.lastPlayedAt)
  if (items.length === 0) return null
  return (
    <section className="tv-quick__section" aria-label="Jump back in">
      <div className="tv-quick__label">JUMP BACK IN</div>
      <div className="tv-quick__recent">
        {items.slice(0, 5).map((game) => (
          <button
            key={game.id}
            type="button"
            className="tv-quick__recent-game"
            aria-label={game.title}
            onClick={() => {
              onClose()
              void navigate({
                to: '/tv/game/$gameId',
                params: { gameId: game.id },
              })
            }}
          >
            <Cover game={game} />
          </button>
        ))}
        <button
          type="button"
          className="tv-quick__recent-more"
          onClick={() => {
            onClose()
            void navigate({ to: '/tv/library' })
          }}
        >
          Library <span aria-hidden="true">›</span>
        </button>
      </div>
    </section>
  )
}

/**
 * The quick menu (≡), one layout in every theme (D60, board 53): the focused game's header, Play,
 * four tiles, the TV mode rows, the games last played, and Power with the pad's hints. With no
 * game focused it is headed "TV mode" and the game section is gone.
 */
export function QuickMenu({
  game,
  onClose,
  onPower,
}: {
  game: LibraryItem | null
  onClose: () => void
  onPower: () => void
}) {
  const queryClient = useQueryClient()
  const clock = useClock()
  const badge = useSavesBadge()
  const [picking, setPicking] = useState(false)
  const details = useQuery({
    queryKey: ['metadata', 'details', game?.id],
    queryFn: () => metadataIpc.details(game!.id),
    enabled: !!game,
    retry: false,
  })
  const favorite = details.data?.collection?.favorite ?? game?.favorite ?? false
  const hidden = details.data?.collection?.hidden ?? game?.hidden ?? false
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['metadata'] })
    void queryClient.invalidateQueries({ queryKey: ['library'] })
  }
  const toggleFavorite = useMutation({
    mutationFn: () =>
      metadataIpc.collection(
        {
          gameId: game!.id,
          favorite: !favorite,
          status: details.data?.collection?.status ?? null,
          hidden: details.data?.collection?.hidden ?? false,
          updatedAt: details.data?.collection?.updatedAt ?? 0,
        },
        details.data?.revision ?? 0,
      ),
    onSettled: refresh,
  })
  const show = useMutation({
    mutationFn: () => showInLibrary(game!.id),
    onSuccess: () =>
      toasts.done({ title: 'Shown in the library', detail: game!.title }),
    onSettled: () => {
      refresh()
      void queryClient.invalidateQueries({ queryKey: LIBRARY_COUNTS_QUERY_KEY })
      onClose()
    },
  })
  if (picking && game)
    return <CollectionPicker game={game} onClose={() => setPicking(false)} />
  return (
    <Sheet
      label="Quick menu"
      className="tv-quick"
      onClose={onClose}
      slide
      footer={
        <footer className="tv-quick__footer">
          <button type="button" className="tv-quick__power" onClick={onPower}>
            <Icon name="power" size={22} />
            Power…
          </button>
          <TvHints
            hints={[
              { action: 'confirm', label: 'Select' },
              { action: 'back', label: 'Close' },
            ]}
          />
        </footer>
      }
    >
      <div className="tv-quick__body">
        {game ? (
          <header className="tv-quick__head">
            <div className="tv-quick__cover" aria-hidden="true">
              <Cover game={game} />
            </div>
            <div className="tv-quick__who">
              <div className="tv-quick__title">{game.title}</div>
              <div className="tv-quick__meta">
                {[
                  storeLabel(game),
                  game.playedMs
                    ? `${formatPlaytime(game.playedMs)} played`
                    : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </div>
              <SavesLine game={game} />
            </div>
          </header>
        ) : (
          <header className="tv-quick__head tv-quick__head--mode">
            <div className="tv-quick__who">
              <div className="tv-quick__title">TV mode</div>
              <div className="tv-quick__meta">
                <span className="tv-quick__clock">{clock}</span>
                <span
                  className={`tv-quick__saves tv-quick__saves--${badge === 'Saves safe' ? 'saves' : 'problem'}`}
                >
                  <span className="tv-quick__dot" aria-hidden="true" />
                  {badge}
                </span>
              </div>
            </div>
          </header>
        )}
        {game ? (
          <section className="tv-quick__section" aria-label="Game">
            <PlayRow game={game} onClose={onClose} />
            <Tiles
              game={game}
              favorite={favorite}
              onFavorite={() => toggleFavorite.mutate()}
              onCollection={() => setPicking(true)}
              onClose={onClose}
            />
            {hidden ? (
              <button
                type="button"
                className="tv-quick__row"
                onClick={() => show.mutate()}
              >
                <Icon name="eyeoff" size={24} />
                <span className="tv-quick__row-label">Show in library</span>
                <span className="tv-quick__row-detail">It is hidden now</span>
              </button>
            ) : null}
          </section>
        ) : null}
        <ModeRows first={!game} onClose={onClose} />
        <Recent onClose={onClose} />
      </div>
    </Sheet>
  )
}
