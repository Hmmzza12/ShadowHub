import { Icon } from '@/components/icons'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { requestCouchMode } from '@/features/couch/navigation'
import { useBanner } from '@/features/feedback/banners'
import { useRunningGame, useCollections } from '@/features/shell/shell-data'
import {
  collectionsIpc,
  COLLECTIONS_QUERY_KEY,
  LIBRARY_COUNTS_QUERY_KEY,
} from '@/lib/collections-ipc'
import { playIpc, type LibraryItem } from '@/lib/ipc'
import { metadataIpc } from '@/lib/metadata-ipc'
import { windowIpc } from '@/lib/window-ipc'
import { saveIpc } from '@/lib/save-ipc'
import { cloudIpc } from '@/lib/cloud-ipc'
import { storeLabel, formatPlaytime } from '@/components/library/game-text'
import { SaveStatus } from '@/components/library/save-status'
import { CachedArtwork } from '@/features/library/cached-artwork'
import { showInLibrary } from '@/features/library/show-in-library'
import { toasts } from '@/features/feedback/toast-queue'
import { TvHints } from './tv-hints'
import { layoutName, nextLayout, useTvSettings } from './tv-data'
import './tv.css'
import { whileBusy } from '@/lib/poll'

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
  icon: ReactNode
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
  onPower,
}: {
  game: LibraryItem | null
  onClose: () => void
  /** Settings › Hold ≡ is off: the power menu is reached from here instead. */
  onPower?: () => void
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
  const hidden = details.data?.collection?.hidden ?? game?.hidden ?? false
  const show = useMutation({
    mutationFn: () => showInLibrary(game!.id),
    onSuccess: () =>
      toasts.done({ title: 'Shown in the library', detail: game!.title }),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ['metadata'] })
      void queryClient.invalidateQueries({ queryKey: ['library'] })
      void queryClient.invalidateQueries({ queryKey: LIBRARY_COUNTS_QUERY_KEY })
      onClose()
    },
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
          {hidden ? (
            <Item
              icon="◉"
              label="Show in library"
              detail="It is hidden now"
              onSelect={() => show.mutate()}
            />
          ) : null}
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
          detail={`${layoutName(layout)} ›`}
          first={!game}
          onSelect={() => void save({ tvLayout: nextLayout(layout) })}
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
        {onPower ? (
          <Item
            icon="⏻"
            label="Power…"
            detail="Sleep, restart, close"
            onSelect={onPower}
          />
        ) : null}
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

type PowerConfirm = 'sleep' | 'restart' | 'shutdown' | 'close'

const CONFIRM: Record<
  PowerConfirm,
  { title: string; question: string; icon: ReactNode; action: string }
> = {
  sleep: {
    title: 'Sleep PC',
    question: 'Put this PC to sleep now?',
    icon: <Icon name="moon" size={24} />,
    action: 'Sleep PC',
  },
  restart: {
    title: 'Restart PC',
    question: 'Restart this PC now?',
    icon: <Icon name="restore" size={24} />,
    action: 'Restart PC',
  },
  shutdown: {
    title: 'Shut down PC',
    question: 'Shut down this PC now?',
    icon: <Icon name="power" size={24} />,
    action: 'Shut down PC',
  },
  close: {
    title: 'Close SHADOW HUB',
    question: 'Close SHADOW HUB now?',
    icon: <Icon name="back" size={24} />,
    action: 'Close SHADOW HUB',
  },
}

/** Whether a save backup or a Cloud sync is running right now. */
function useSavesBusy() {
  const saves = useQuery({
    queryKey: ['saves', 'view', 'all'],
    queryFn: () => saveIpc.view(null),
    retry: false,
    refetchInterval: whileBusy(2_000),
  })
  const cloud = useQuery({
    queryKey: ['cloud', 'view'],
    queryFn: cloudIpc.view,
    retry: false,
    refetchInterval: whileBusy(2_000),
  })
  return !!saves.data?.busy || !!cloud.data?.busy
}

/**
 * D2 power menu (hold ≡). Sleep, restart and shut down always ask once more (Cancel first) and
 * warn while a game runs; Close SHADOW HUB asks only while a game runs or saves are being backed
 * up or synced; Exit TV mode never asks.
 */
export function PowerMenu({ onClose }: { onClose: () => void }) {
  const running = useRunningGame()
  const busy = useSavesBusy()
  const [confirm, setConfirm] = useState<PowerConfirm | null>(null)
  const [error, setError] = useState<string | null>(null)
  const power = (action: 'sleep' | 'restart' | 'shutdown') =>
    windowIpc
      .power(action)
      .then(onClose)
      .catch((cause: unknown) =>
        setError(typeof cause === 'string' ? cause : 'That didn’t work.'),
      )
  const closeApp = () => {
    if (running || busy) setConfirm('close')
    else void windowIpc.close()
  }
  if (confirm) {
    const text = CONFIRM[confirm]
    return (
      <Sheet
        key={confirm}
        label={text.title}
        className="tv-sheet--power"
        onClose={() => setConfirm(null)}
      >
        <div className="tv-sheet__title">{text.question}</div>
        {running ? (
          <p className="tv-sheet__warning">
            {confirm === 'close'
              ? `${running.title ?? 'A game'} keeps running, but SHADOW HUB stops tracking its playtime and won’t back up its saves when you quit.`
              : `${running.title ?? 'A game'} will close. Save in game first.`}
          </p>
        ) : null}
        {busy && confirm === 'close' ? (
          <p className="tv-sheet__warning">
            A save backup or Cloud sync is still running. Closing now stops it
            before it finishes.
          </p>
        ) : null}
        <Item
          icon={<Icon name="back" size={24} />}
          label="Cancel"
          first
          onSelect={() => setConfirm(null)}
        />
        <Item
          icon={text.icon}
          label={text.action}
          onSelect={() =>
            confirm === 'close' ? void windowIpc.close() : void power(confirm)
          }
        />
      </Sheet>
    )
  }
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
          icon={<Icon name="swap" size={24} />}
          label="Exit TV mode"
          first
          onSelect={() => {
            onClose()
            requestCouchMode(false)
          }}
        />
        <Item
          icon={<Icon name="back" size={24} />}
          label="Close SHADOW HUB"
          detail={running || busy ? 'asks first' : undefined}
          onSelect={closeApp}
        />
      </section>
      <section className="tv-menu-group" aria-label="This PC">
        <div className="tv-menu-group__label">THIS PC</div>
        <Item
          icon={<Icon name="moon" size={24} />}
          label="Sleep PC…"
          detail="asks again"
          onSelect={() => setConfirm('sleep')}
        />
        <Item
          icon={<Icon name="restore" size={24} />}
          label="Restart PC…"
          detail="asks again"
          onSelect={() => setConfirm('restart')}
        />
        <Item
          icon={<Icon name="power" size={24} />}
          label="Shut down PC…"
          detail="asks again"
          onSelect={() => setConfirm('shutdown')}
        />
      </section>
    </Sheet>
  )
}
