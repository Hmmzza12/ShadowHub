import { Icon } from '@/components/icons'
import { ActionKey } from '@/components/controller/action-key'
import { playSound } from '@/features/sound/engine'
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { requestCouchMode } from '@/features/couch/navigation'
import { cascadeSheet } from '@/features/motion/pack-1'
import { openPowerMenu } from '@/features/motion/pack-2'
import { clearFade, fadeToBlack } from '@/features/motion/pack-3'
import { useRunningGame, useCollections } from '@/features/shell/shell-data'
import { collectionsIpc, COLLECTIONS_QUERY_KEY } from '@/lib/collections-ipc'
import type { LibraryItem } from '@/lib/ipc'
import { windowIpc } from '@/lib/window-ipc'
import { saveIpc } from '@/lib/save-ipc'
import { cloudIpc } from '@/lib/cloud-ipc'
import { TvHints } from './tv-hints'
import { tvModal } from './tv-modal-store'
import './tv.css'
import { whileBusy } from '@/lib/poll'

/**
 * A TV sheet, modal, closed by B or Esc. The quick menu is a panel on the right edge in every theme
 * (D60) and slides in; the power sheets keep their own shape per theme.
 */
export function Sheet({
  label,
  className,
  onClose,
  children,
  slide = false,
  footer,
}: {
  label: string
  className: string
  onClose: () => void
  children: ReactNode
  /** Arrives from the right in 220 ms (instant when motion is off). */
  slide?: boolean
  /** Replaces the default Select / Close hints (the quick menu draws its own footer). */
  footer?: ReactNode
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const opener = useRef<Element | null>(null)
  const closeRef = useRef(onClose)
  useEffect(() => {
    closeRef.current = onClose
  })
  // A layout effect: the slide's first position is set before the sheet is first drawn, so it is never
  // seen once in its place and then thrown aside (D84).
  useLayoutEffect(() => {
    const element = dialog.current
    if (!element) return
    opener.current = document.activeElement
    // Not showModal(): a modal dialog sits in the browser's top layer, outside the scaled 1280 x 720
    // canvas (D32), and would not scale with the rest of TV mode. The sheet stays inside the canvas,
    // with its own scrim, and the screen under it is made inert by the layout.
    if (!element.open) element.show()
    element.querySelector<HTMLElement>('[data-focus-default]')?.focus()
    // D66 (13): the dim fades in, the sheet slides in and its items follow one by one.
    if (slide)
      cascadeSheet({
        dim: element.previousElementSibling as HTMLElement | null,
        sheet: element,
        items: element.querySelectorAll<HTMLElement>('button'),
      })
    // D66 (15): the power sheet that the hold opens scales up and its rows follow.
    else if (className.includes('tv-sheet--power'))
      openPowerMenu(element, element.querySelectorAll<HTMLElement>('button'))
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        closeRef.current()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      if (opener.current instanceof HTMLElement && opener.current.isConnected)
        opener.current.focus()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once, when the sheet opens
  }, [])
  return (
    <>
      <div
        className={
          className.includes('tv-quick')
            ? 'tv-sheet-scrim tv-sheet-scrim--quick'
            : 'tv-sheet-scrim'
        }
        aria-hidden="true"
        onClick={onClose}
      />
      <dialog
        ref={dialog}
        className={`tv-sheet ${className}`}
        data-nav="vertical"
        aria-label={label}
        aria-modal="true"
        onCancel={(event) => {
          event.preventDefault()
          onClose()
        }}
      >
        {children}
        <button type="button" hidden data-couch-back onClick={onClose}>
          Close
        </button>
        {footer ?? (
          <div className="tv-sheet__hints">
            <TvHints
              hints={[
                { action: 'confirm', label: 'Select' },
                { action: 'back', label: 'Close' },
              ]}
            />
          </div>
        )}
      </dialog>
    </>
  )
}

export function Item({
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

export function CollectionPicker({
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
  { question: string; glyph: string; action: string }
> = {
  sleep: {
    question: 'Put this PC to sleep now?',
    glyph: '☾',
    action: 'Sleep PC',
  },
  restart: {
    question: 'Restart this PC now?',
    glyph: '↻',
    action: 'Restart PC',
  },
  shutdown: {
    question: 'Shut down this PC now?',
    glyph: '⏻',
    action: 'Shut down PC',
  },
  close: {
    question: 'Close SHADOW HUB now?',
    glyph: '✕',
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
  const [error, setError] = useState<string | null>(null)
  // D66 (35): Sleep and Restart dim the screen to black first (600 ms), with a small line.
  const power = (action: 'sleep' | 'restart' | 'shutdown') => {
    playSound('sleep')
    return (
      action === 'shutdown'
        ? Promise.resolve()
        : fadeToBlack(action === 'sleep' ? 'Going to sleep…' : 'Restarting…')
    )
      .then(() => windowIpc.power(action))
      .then(onClose)
      .catch((cause: unknown) => {
        clearFade()
        setError(typeof cause === 'string' ? cause : 'That didn’t work.')
      })
  }
  // Sleep, restart and shut down always ask once more, in a Shadow Mode modal that starts on Cancel; Close SHADOW HUB asks
  // only while a game runs or saves are being backed up or synced.
  const ask = async (what: PowerConfirm) => {
    const text = CONFIRM[what]
    const warnings = [
      running
        ? what === 'close'
          ? `${running.title ?? 'A game'} keeps running, but SHADOW HUB stops tracking its playtime and won’t back up its saves when you quit.`
          : `${running.title ?? 'A game'} will close. Save in game first.`
        : null,
      busy && what === 'close'
        ? 'A save backup or Cloud sync is still running. Closing now stops it before it finishes.'
        : null,
    ].filter(Boolean)
    const answer = await tvModal.ask({
      icon: { glyph: text.glyph, tone: 'danger' },
      title: text.question,
      body: warnings.length ? warnings.join(' ') : undefined,
      buttons: [
        { id: 'cancel', label: 'Cancel', safe: true },
        { id: 'go', label: text.action, tone: 'danger' },
      ],
    })
    if (answer !== 'go') return
    if (what === 'close') void windowIpc.close()
    else void power(what)
  }
  const closeApp = () => {
    if (running || busy) void ask('close')
    else void windowIpc.close()
  }
  return (
    <Sheet
      key="power"
      label="Power"
      className="tv-sheet--power"
      onClose={onClose}
    >
      <div className="tv-sheet__title">Power</div>
      <p className="tv-sheet__meta">
        Hold <ActionKey action="menu" /> anywhere to open this.
      </p>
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
          label="Exit Shadow Mode"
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
          onSelect={() => void ask('sleep')}
        />
        <Item
          icon={<Icon name="restore" size={24} />}
          label="Restart PC…"
          detail="asks again"
          onSelect={() => void ask('restart')}
        />
        <Item
          icon={<Icon name="power" size={24} />}
          label="Shut down PC…"
          detail="asks again"
          onSelect={() => void ask('shutdown')}
        />
      </section>
    </Sheet>
  )
}
