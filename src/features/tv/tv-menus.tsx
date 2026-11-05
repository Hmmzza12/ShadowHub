import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { requestCouchMode } from '@/features/couch/navigation'
import { useBanner } from '@/features/feedback/banners'
import { useRunningGame, useCollections } from '@/features/shell/shell-data'
import { collectionsIpc, COLLECTIONS_QUERY_KEY } from '@/lib/collections-ipc'
import { playIpc, type LibraryItem } from '@/lib/ipc'
import { metadataIpc } from '@/lib/metadata-ipc'
import { windowIpc } from '@/lib/window-ipc'
import { storeLabel, formatPlaytime } from '@/components/library/game-text'
import { SaveStatus } from '@/components/library/save-status'
import { CachedArtwork } from '@/features/library/cached-artwork'
import { TvHints } from './tv-hints'
import { useTvSettings } from './tv-data'
import './tv.css'

/** A TV sheet (Obsidian: right edge; Aurora: centred card), modal, closed by B or Esc. */
function Sheet({
  label,
  className,
  onClose,
  children,
}: {
  label: string
  className: string
  onClose: () => void
  children: ReactNode
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const opener = useRef<Element | null>(null)
  useEffect(() => {
    const element = dialog.current
    if (!element) return
    opener.current = document.activeElement
    if (!element.open) element.showModal()
    element.querySelector<HTMLElement>('[data-focus-default]')?.focus()
    return () => {
      if (opener.current instanceof HTMLElement && opener.current.isConnected)
        opener.current.focus()
    }
  }, [])
  return (
    <dialog
      ref={dialog}
      className={`tv-sheet ${className}`}
      aria-label={label}
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
    >
      {children}
      <button type="button" hidden data-couch-back onClick={onClose}>
        Close
      </button>
      <div className="tv-sheet__hints">
        <TvHints
          hints={[
            { action: 'confirm', label: 'Select' },
            { action: 'back', label: 'Close' },
          ]}
        />
      </div>
    </dialog>
  )
}

function Item({
  icon,
  label,
  detail,
  onSelect,
  disabledReason,
  first = false,
}: {
  icon: string
  label: string
  detail?: string
  onSelect: () => void
  disabledReason?: string
  first?: boolean
}) {
  return (
    <button
      type="button"
      className="tv-menu-item"
      data-focus-default={first || undefined}
      aria-disabled={disabledReason ? true : undefined}
      aria-describedby={undefined}
      onClick={() => {
        if (!disabledReason) onSelect()
      }}
    >
      <span className="tv-menu-item__icon" aria-hidden="true">
        {icon}
      </span>
      <span className="tv-menu-item__label">{label}</span>
      {disabledReason || detail ? (
        <span className="tv-menu-item__detail">{disabledReason ?? detail}</span>
      ) : null}
    </button>
  )
}

/**
 * D1 quick menu (≡). Same items, wording and first focus in both themes (D44); only the shape
 * differs. The current banner's action is offered too.
 */
export function QuickMenu({
  game,
  onClose,
}: {
  game: LibraryItem | null
  onClose: () => void
}) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const banner = useBanner()
  const { layout, save } = useTvSettings()
  const [picking, setPicking] = useState(false)
  const details = useQuery({
    queryKey: ['metadata', 'details', game?.id],
    queryFn: () => metadataIpc.details(game!.id),
    enabled: !!game,
    retry: false,
  })
  const favorite = details.data?.collection?.favorite ?? game?.favorite ?? false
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
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ['metadata'] })
      void queryClient.invalidateQueries({ queryKey: ['library'] })
      onClose()
    },
  })
  const play = useMutation({
    mutationFn: async () => {
      const usable = (await playIpc.choices(game!.id)).filter(
        (c) => c.available,
      )
      if (usable.length === 1)
        await playIpc.launch(game!.id, usable[0]!.associationId)
      else
        await navigate({ to: '/tv/game/$gameId', params: { gameId: game!.id } })
    },
    onSettled: onClose,
  })
  const action = banner?.actions?.[0]
  const hero =
    details.data?.artwork.find(
      (art) => art.kind === 'hero' && art.selected && art.relativePath,
    )?.id ?? game?.coverId
  if (picking && game)
    return <CollectionPicker game={game} onClose={() => setPicking(false)} />
  return (
    <Sheet label="Quick menu" className="tv-sheet--quick" onClose={onClose}>
      {game ? (
        <header className="tv-sheet__game">
          <div className="tv-sheet__art" aria-hidden="true">
            {hero ? <CachedArtwork id={hero} alt="" /> : null}
          </div>
          <div>
            <div className="tv-sheet__title">{game.title}</div>
            <div className="tv-sheet__meta">
              {[
                storeLabel(game),
                game.playedMs
                  ? `${formatPlaytime(game.playedMs)} played`
                  : null,
              ]
                .filter(Boolean)
                .join(' · ')}{' '}
              · <SaveStatus status={game.saveStatus ?? 'local'} />
            </div>
          </div>
        </header>
      ) : null}
      {game ? (
        <section className="tv-menu-group" aria-label="Game">
          <div className="tv-menu-group__label">GAME</div>
          <Item icon="▶" label="Play" first onSelect={() => play.mutate()} />
          <Item
            icon={favorite ? '★' : '☆'}
            label={favorite ? 'Remove from Favorites' : 'Add to Favorites'}
            onSelect={() => toggleFavorite.mutate()}
          />
          <Item
            icon="▤"
            label="Add to collection…"
            onSelect={() => setPicking(true)}
          />
          <Item
            icon="⟲"
            label="Saves & restore…"
            onSelect={() => {
              onClose()
              void navigate({
                to: '/tv/game/$gameId',
                params: { gameId: game.id },
                search: { tab: 'saves' },
              })
            }}
          />
          <Item
            icon="ⓘ"
            label="Game details"
            onSelect={() => {
              onClose()
              void navigate({
                to: '/tv/game/$gameId',
                params: { gameId: game.id },
              })
            }}
          />
        </section>
      ) : null}
      <section className="tv-menu-group" aria-label="TV mode">
        <div className="tv-menu-group__label">TV MODE</div>
        <Item
          icon="▦"
          label="Home layout"
          detail={layout === 'rows' ? 'Rows ›' : 'Spotlight ›'}
          first={!game}
          onSelect={() =>
            void save({ tvLayout: layout === 'rows' ? 'spotlight' : 'rows' })
          }
        />
        <Item
          icon="⚙"
          label="TV settings"
          detail="Layout, controllers"
          onSelect={() => {
            onClose()
            void navigate({ to: '/tv/settings' })
          }}
        />
        <Item
          icon="⇄"
          label="Back to desktop mode"
          onSelect={() => {
            onClose()
            requestCouchMode(false)
          }}
        />
        {action ? (
          <Item
            icon="☁"
            label={action.label}
            detail={banner?.title}
            onSelect={() => {
              onClose()
              action.run()
            }}
          />
        ) : null}
      </section>
    </Sheet>
  )
}

function CollectionPicker({
  game,
  onClose,
}: {
  game: LibraryItem
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const collections = useCollections()
  const member = useQuery({
    queryKey: ['collections', 'of-game', game.id],
    queryFn: () => collectionsIpc.ofGame(game.id),
    retry: false,
  })
  const ids = new Set(member.data ?? [])
  const toggle = useMutation({
    mutationFn: (id: string) =>
      ids.has(id)
        ? collectionsIpc.removeGames(id, [game.id])
        : collectionsIpc.addGames(id, [game.id]),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: COLLECTIONS_QUERY_KEY })
      void queryClient.invalidateQueries({
        queryKey: ['collections', 'of-game', game.id],
      })
    },
  })
  return (
    <Sheet
      label="Add to collection"
      className="tv-sheet--quick"
      onClose={onClose}
    >
      <div className="tv-menu-group__label">
        ADD {game.title.toUpperCase()} TO
      </div>
      {collections.data?.length ? (
        collections.data.map((collection, index) => (
          <Item
            key={collection.id}
            icon={ids.has(collection.id) ? '✓' : '▤'}
            label={collection.name}
            detail={`${collection.gameCount} games`}
            first={index === 0}
            onSelect={() => toggle.mutate(collection.id)}
          />
        ))
      ) : (
        <p className="tv-sheet__empty">
          No collections yet. Create one on the desktop with “+” in the sidebar.
        </p>
      )}
    </Sheet>
  )
}

/** D2 power menu (hold ≡). Warns while a game runs; restart and shut down ask once more. */
export function PowerMenu({ onClose }: { onClose: () => void }) {
  const running = useRunningGame()
  const [confirm, setConfirm] = useState<'restart' | 'shutdown' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const power = (action: 'sleep' | 'restart' | 'shutdown') =>
    windowIpc
      .power(action)
      .then(onClose)
      .catch((cause: unknown) =>
        setError(typeof cause === 'string' ? cause : 'That didn’t work.'),
      )
  if (confirm)
    return (
      <Sheet
        key={confirm}
        label={confirm === 'restart' ? 'Restart PC' : 'Shut down PC'}
        className="tv-sheet--power"
        onClose={() => setConfirm(null)}
      >
        <div className="tv-sheet__title">
          {confirm === 'restart'
            ? 'Restart this PC now?'
            : 'Shut down this PC now?'}
        </div>
        {running ? (
          <p className="tv-sheet__warning">
            {running.title ?? 'A game'} will close. Save in game first.
          </p>
        ) : null}
        <Item icon="←" label="Cancel" first onSelect={() => setConfirm(null)} />
        <Item
          icon={confirm === 'restart' ? '↻' : '⏻'}
          label={confirm === 'restart' ? 'Restart PC' : 'Shut down PC'}
          onSelect={() => void power(confirm)}
        />
      </Sheet>
    )
  return (
    <Sheet
      key="power"
      label="Power"
      className="tv-sheet--power"
      onClose={onClose}
    >
      <div className="tv-sheet__title">Power</div>
      <p className="tv-sheet__meta">Hold ≡ anywhere to open this.</p>
      {running ? (
        <div className="tv-sheet__warning" role="status">
          <b>{running.title ?? 'A game'} is still running.</b> Sleep, restart
          and shut down will close it. Save in game first.
        </div>
      ) : null}
      {error ? (
        <p className="tv-sheet__warning" role="alert">
          {error}
        </p>
      ) : null}
      <section className="tv-menu-group" aria-label="SHADOW HUB">
        <div className="tv-menu-group__label">SHADOW HUB</div>
        <Item
          icon="⏏"
          label="Exit TV mode"
          first
          onSelect={() => {
            onClose()
            requestCouchMode(false)
          }}
        />
        <Item
          icon="✕"
          label="Close SHADOW HUB"
          onSelect={() => void windowIpc.close()}
        />
      </section>
      <section className="tv-menu-group" aria-label="This PC">
        <div className="tv-menu-group__label">THIS PC</div>
        <Item icon="☾" label="Sleep PC" onSelect={() => void power('sleep')} />
        <Item
          icon="↻"
          label="Restart PC…"
          detail="asks again"
          onSelect={() => setConfirm('restart')}
        />
        <Item
          icon="⏻"
          label="Shut down PC…"
          detail="asks again"
          onSelect={() => setConfirm('shutdown')}
        />
      </section>
    </Sheet>
  )
}
