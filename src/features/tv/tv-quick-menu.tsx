import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { splashThen } from '@/features/motion/play-splash'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { Icon, type IconName } from '@/components/icons'
import { ArtFallback } from '@/components/library/game-art'
import {
  formatPlaytime,
  availability,
  launchStateFor,
  minutesSince,
  notReadyWords,
  storeLabel,
  unlinked,
} from '@/components/library/game-text'
import { ActionKey } from '@/components/controller/action-key'
import { useController } from '@/features/controller/controller-context'
import { buttonActions, emitAction } from '@/features/controller/input'
import { hintGlyphs, useHintStyle } from '@/features/controller/hint-style'
import {
  buttonName,
  buttonRole,
  padModel,
} from '@/features/controller/pad-info'
import { requestCouchMode } from '@/features/couch/navigation'
import { useSaveSummary } from '@/features/details/details-data'
import { useLaunchControls } from '@/features/details/launch-controls'
import {
  DRIVE_AWAY,
  MISSING_FILE,
  MISSING_PROGRAM,
} from '@/features/details/missing-words'
import { useBanner } from '@/features/feedback/banners'
import { toasts } from '@/features/feedback/toast-queue'
import { playLaunch } from '@/features/motion/pack-1'
import { CachedArtwork } from '@/features/library/cached-artwork'
import { useLaunchStatuses, useNow } from '@/features/library/library-data'
import { showInLibrary } from '@/features/library/show-in-library'
import { ago } from '@/features/shell/shell-data'
import { useSaveFolderGone } from '@/features/saves/missing-folders'
import { LIBRARY_COUNTS_QUERY_KEY } from '@/lib/collections-ipc'
import { playIpc, type LibraryItem } from '@/lib/ipc'
import { metadataIpc } from '@/lib/metadata-ipc'
import { CollectionPicker, Sheet } from './tv-menus'
import { rateSheet } from '@/features/rating/rate-store'
import { tvProperties } from './tv-properties'
import {
  cycleLayout,
  layoutName,
  useClock,
  useTvGames,
  useTvSettings,
} from './tv-data'
import { useSavesBadge } from '@/features/saves/saves-overview'
import { TvHints } from './tv-hints'
import { tvModal } from './tv-modal-store'
import { removeFromLibraryTv, useLeaveTvGame } from './tv-remove'
import './tv-quick-menu.css'

/** The saves line under the title, in the saves colour, from the real backup state. */
function SavesLine({ game }: { game: LibraryItem }) {
  const saves = useSaveSummary(game.id)
  const gone = useSaveFolderGone(game.id)
  if (saves.isPending) return null
  let text: string
  let tone: 'saves' | 'problem' | 'off' = 'saves'
  if (gone) {
    text = 'Save folder missing'
    tone = 'problem'
  } else if (saves.conflict) {
    text = 'Save conflict'
    tone = 'problem'
  } else if (saves.profiles.length === 0) {
    text = 'No save backups yet'
    tone = 'off'
  } else if (saves.lastBackupAt === null) {
    text = 'Not backed up yet'
    tone = 'off'
  } else if (saves.lastSyncAt !== null) {
    text = `Synced to Cloud · ${ago(saves.lastSyncAt)}`
  } else {
    text = `Saves backed up · ${ago(saves.lastBackupAt)}`
  }
  return (
    <div className={`tv-quick__saves tv-quick__saves--${tone}`}>
      <span aria-hidden="true">● </span>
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

/** The filled play triangle of board 53, drawn as the board draws it. */
function PlayGlyph() {
  return (
    <svg
      width="22"
      height="22"
      viewBox="0 0 24 24"
      fill="currentColor"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M8 5.5v13l10.5-6.5z" />
    </svg>
  )
}

/**
 * Play, with "Last played …" inside it on the right; "Playing now · N min" while the game runs (A
 * does nothing); or, for a game that is not installed, "Install on <store>" (the D10 hand-off), and
 * when the store has no hand-off it says why, as on the desktop. Focused when the menu opens.
 */
function PlayRow({
  game,
  onClose,
}: {
  game: LibraryItem
  onClose: () => void
}) {
  const navigate = useNavigate()
  const client = useQueryClient()
  const leaveGame = useLeaveTvGame()
  const launches = useLaunchStatuses()
  const launch = launchStateFor(game.id, launches.data)
  const now = useNow(launch?.kind === 'running')
  const state = availability(game)
  const store = storeLabel(game) ?? 'its store'
  const controls = useLaunchControls(game, launch, storeLabel(game))
  const reasonId = useId()
  const install = useQuery({
    queryKey: ['handoff', 'install', game.id],
    queryFn: () => playIpc.handoffChoices(game.id, 'install'),
    enabled: state === 'install',
    retry: false,
  })
  const usable = (install.data ?? []).find((choice) => choice.available)
  const play = useMutation({
    mutationFn: async () => {
      const choices = (await playIpc.choices(game.id)).filter(
        (choice) => choice.available,
      )
      if (choices.length === 1)
        await splashThen(game.title, () =>
          playIpc.launch(game.id, choices[0]!.associationId),
        )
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
  let kind: 'play' | 'running' | 'starting' | 'install' | 'unavailable' = 'play'
  let label = 'Play'
  let side: string | null = game.lastPlayedAt
    ? `Last played ${ago(game.lastPlayedAt)}`
    : null
  let reason: string | null = null
  let action: (() => void) | null = () => play.mutate()
  if (launch?.kind === 'running') {
    const minutes = minutesSince(launch.startedAt, now)
    kind = 'running'
    label = `Playing now${minutes === null ? '' : ` · ${minutes} min`}`
    side = controls.closing ? 'Closing…' : 'Running'
    reason = controls.message
    action = null
  } else if (launch?.kind === 'starting') {
    kind = 'starting'
    label = controls.closing ? 'Closing…' : 'Starting…'
    side = null
    reason = controls.message
    action = null
  } else if (state === 'away') {
    kind = 'unavailable'
    label = 'Drive not connected'
    side = null
    reason = DRIVE_AWAY
    action = null
  } else if (state === 'missing') {
    kind = 'unavailable'
    label = 'Not found'
    side = null
    reason = unlinked(game) ? MISSING_PROGRAM : MISSING_FILE
    action = null
  } else if (state === 'install' && usable) {
    kind = 'install'
    label = `Install on ${usable.label}`
    side = `opens ${usable.label} ↗`
    action = () => handoff.mutate(usable.associationId)
  } else if (state === 'install') {
    kind = 'unavailable'
    label = `Install on ${store}`
    side = null
    reason = install.isPending
      ? null
      : install.data?.[0]?.message ||
        `Install it in ${store}; it shows here once it’s installed.`
    action = null
  }
  const idle = action === null || play.isPending || handoff.isPending
  const button = useRef<HTMLButtonElement>(null)
  const fill = useRef<HTMLSpanElement>(null)
  return (
    <div className="tv-quick__play">
      <button
        ref={button}
        type="button"
        className="tv-quick__play-button"
        data-kind={kind}
        data-focus-default
        aria-disabled={idle ? true : undefined}
        aria-describedby={reason ? reasonId : undefined}
        onClick={() => {
          if (idle) return
          // D66 (4): the button dips and a fill runs across it, while the game starts.
          if (kind === 'play' && button.current)
            void playLaunch({
              button: button.current,
              fill: fill.current,
              cover: null,
              running: () => {},
            })
          action?.()
        }}
      >
        <span className="tv-quick__fill" ref={fill} aria-hidden="true" />
        {kind === 'play' ? (
          <PlayGlyph />
        ) : kind === 'running' ? (
          <span className="tv-quick__live" aria-hidden="true" />
        ) : kind === 'install' ? (
          <Icon name="download" size={22} />
        ) : null}
        {label}
        {side ? <span className="tv-quick__play-side">{side}</span> : null}
      </button>
      {reason ? (
        <p id={reasonId} className="tv-quick__why">
          {reason}
        </p>
      ) : null}
      {controls.controls.map((control) => (
        <button
          key={control.id}
          type="button"
          className="tv-quick__row tv-quick__row--game"
          data-tone={control.id === 'force' ? 'danger' : undefined}
          aria-disabled={controls.pending || undefined}
          onClick={control.run}
        >
          <Icon name={control.id === 'keep' ? 'play' : 'power'} size={22} />
          <span className="tv-quick__row-label">{control.label}</span>
        </button>
      ))}
      {state === 'missing' && !launch && unlinked(game) ? (
        <>
          <button
            type="button"
            className="tv-quick__row tv-quick__row--game"
            onClick={() => {
              onClose()
              void tvModal
                .needsDesktop('Finding a moved game')
                .then((go) => (go ? requestCouchMode(false) : undefined))
            }}
          >
            <Icon name="search" size={22} />
            <span className="tv-quick__row-label">Locate…</span>
          </button>
          <button
            type="button"
            className="tv-quick__row tv-quick__row--game"
            onClick={() => {
              onClose()
              void removeFromLibraryTv(game, client).then((removed) => {
                if (removed) leaveGame(game.id)
              })
            }}
          >
            <Icon name="eyeoff" size={22} />
            <span className="tv-quick__row-label">Remove from library</span>
          </button>
        </>
      ) : null}
    </div>
  )
}

/** Favorite, Collection, Saves, Details, Properties: five rows, one under the other; Up and Down move between them. */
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
      className="tv-quick__row"
      aria-pressed={pressed}
      data-on={pressed || undefined}
      onClick={onSelect}
    >
      <Icon name={icon} size={22} />
      <span className="tv-quick__row-label">{label}</span>
      {pressed !== undefined ? (
        <span className="tv-quick__row-detail">{pressed ? 'On' : 'Off'}</span>
      ) : null}
    </button>
  )
  return (
    <div className="tv-quick__tiles" role="group" aria-label="Game">
      {tile('star', 'Favorite', onFavorite, favorite)}
      {tile('stack', 'Collection', onCollection)}
      {tile('restore', 'Saves', () => open('saves'))}
      {tile('info', 'Details', () => open())}
      {tile('star', 'Rate', () => {
        onClose()
        rateSheet.open(game)
      })}
      {tile('gear', 'Properties', () => {
        onClose()
        tvProperties.open(game)
      })}
    </div>
  )
}

/** The name of the button that searches on the pad in use ("View"), or the key without one. */
function useSearchButtonName() {
  const { pads, active, settings } = useController()
  const style = useHintStyle()
  const detected = pads.find((candidate) => candidate.index === active)
  if (!hintGlyphs(detected, style).showPad) return '/'
  const bindings = JSON.parse(settings.bindingsJson) as number[]
  const role = buttonRole(bindings[buttonActions.indexOf('search')] ?? -1)
  return role ? buttonName(padModel(detected), role) : null
}

/**
 * SHADOW MODE: Home layout (‹ value ›, the D-pad changes it), Search, TV settings, Back to desktop. A
 * hidden game's "Show in library" and the current banner's action follow them, only when there is
 * one, so the rows of the board keep their places.
 */
function ModeRows({
  first,
  onClose,
  extra,
}: {
  first: boolean
  onClose: () => void
  extra?: ReactNode
}) {
  const navigate = useNavigate()
  const banner = useBanner()
  const { layout, save } = useTvSettings()
  const searchButton = useSearchButtonName()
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
    detail?: string | null,
  ) => (
    <button type="button" className="tv-quick__row" onClick={onSelect}>
      <Icon name={icon} size={22} />
      <span className="tv-quick__row-label">{label}</span>
      {detail ? <span className="tv-quick__row-detail">{detail}</span> : null}
    </button>
  )
  return (
    <section className="tv-quick__section" aria-label="Shadow Mode">
      <div className="tv-quick__label">SHADOW MODE</div>
      <button
        type="button"
        ref={layoutRow}
        className="tv-quick__row"
        data-focus-default={first || undefined}
        onClick={() => change(1)}
      >
        <Icon name="grid" size={22} />
        <span className="tv-quick__row-label">Home layout</span>
        <span className="tv-quick__row-detail">
          <span aria-hidden="true">‹</span> {layoutName(layout)}{' '}
          <span aria-hidden="true">›</span>
        </span>
      </button>
      {row(
        'search',
        'Search',
        () => {
          onClose()
          // After the menu has gone, so the screen behind it answers (the Store searches the Store).
          window.setTimeout(() => emitAction('search'), 0)
        },
        searchButton,
      )}
      {row('gear', 'Shadow Mode settings', () => {
        onClose()
        void navigate({ to: '/tv/settings' })
      })}
      {row('swap', 'Back to desktop', () => {
        onClose()
        requestCouchMode(false)
      })}
      {extra}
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
      <div className="tv-quick__recent" data-nav="row">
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
 * game focused it is headed "Shadow Mode" and the game section is gone.
 */
export function QuickMenu({
  game,
  onClose,
  onPower,
  holdHint,
}: {
  game: LibraryItem | null
  onClose: () => void
  onPower: () => void
  /** Settings › Hold ≡ is on: the footer says "hold ≡" beside Power…. */
  holdHint: boolean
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
            <Icon name="power" size={18} />
            Power…
          </button>
          {holdHint ? (
            <span className="tv-quick__hold">
              hold <ActionKey action="menu" />
            </span>
          ) : null}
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
                  notReadyWords(game),
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </div>
              <SavesLine game={game} />
            </div>
          </header>
        ) : (
          <header className="tv-quick__head tv-quick__head--mode">
            <div className="tv-quick__mode-icon" aria-hidden="true">
              <Icon name="tv" size={28} />
            </div>
            <div className="tv-quick__who">
              <div className="tv-quick__title">Shadow Mode</div>
              <div className="tv-quick__meta">
                <span className="tv-quick__clock">{clock}</span>
                {badge ? (
                  <>
                    <span aria-hidden="true"> · </span>
                    <span
                      className={`tv-quick__saves tv-quick__saves--${badge.tone}`}
                    >
                      <span aria-hidden="true">● </span>
                      {badge.text}
                    </span>
                  </>
                ) : null}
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
          </section>
        ) : null}
        <ModeRows
          first={!game}
          onClose={onClose}
          extra={
            game && hidden ? (
              <button
                type="button"
                className="tv-quick__row"
                onClick={() => show.mutate()}
              >
                <Icon name="eyeoff" size={22} />
                <span className="tv-quick__row-label">Show in library</span>
                <span className="tv-quick__row-detail">It is hidden now</span>
              </button>
            ) : null
          }
        />
        <Recent onClose={onClose} />
      </div>
    </Sheet>
  )
}
