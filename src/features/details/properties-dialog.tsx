import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react'
import { useQuery } from '@tanstack/react-query'
import { Icon, type IconName } from '@/components/icons'
import { ArtFallback } from '@/components/library/game-art'
import { formatPlaytime, storeLabel } from '@/components/library/game-text'
import { StoreMark } from '@/components/library/store-mark'
import { CachedArtwork } from '@/features/library/cached-artwork'
import { scaleIn } from '@/features/motion/moments'
import { TvHints } from '@/features/tv/tv-hints'
import { playIpc, type LibraryItem } from '@/lib/ipc'
import { metadataIpc } from '@/lib/metadata-ipc'
import { focusables, nearest } from '@/features/controller/spatial'
import { AdvancedTab } from './properties-advanced'
import { ArtworkTab } from './properties-artwork'
import { GeneralTab } from './properties-general'
import { WindowContext } from './properties-context'
import { LaunchTab } from './properties-launch'
import { StoreMatchTab } from './properties-match'
import { TimeTab } from './properties-time'
import './properties-dialog.css'

type Tab = 'general' | 'artwork' | 'launch' | 'time' | 'match' | 'advanced'
const TABS: readonly (readonly [Tab, string, IconName])[] = [
  ['general', 'General', 'list'],
  ['artwork', 'Artwork', 'image'],
  ['launch', 'Launch', 'playc'],
  ['time', 'Play time', 'clock'],
  ['match', 'Store match', 'bag'],
  ['advanced', 'Advanced', 'gear'],
]

/**
 * Game properties (plan §18, D96, D97; design 04 v2): a solid window with the game's art, cover, name and store on
 * top, a list of tabs on the left and the tab's rows on the right. Every change is saved as it is made. In Shadow
 * Mode the same window fills the screen and the D-pad moves through the tabs and the rows; B closes it.
 */
export function PropertiesDialog({
  game,
  revision,
  onClose,
  onRemove,
  tv = false,
}: {
  game: LibraryItem
  revision: number
  onClose: () => void
  /** Shows "Remove from library" under Advanced; the page that opened this window does the removing. */
  onRemove?: () => void
  /** Shadow Mode: full screen, inside the scaled canvas. */
  tv?: boolean
}) {
  const [tab, setTab] = useState<Tab>('general')
  const tabs = useRef<Partial<Record<Tab, HTMLButtonElement | null>>>({})
  const dialog = useRef<HTMLDialogElement>(null)
  const opener = useRef<Element | null>(null)
  const details = useQuery({
    queryKey: ['metadata', 'details', game.id],
    queryFn: () => metadataIpc.details(game.id),
    retry: false,
  })
  const folder = useQuery({
    queryKey: ['game', 'folder', game.id],
    queryFn: () => playIpc.folder(game.id),
    retry: false,
  })
  const current = details.data?.revision ?? revision
  const name = details.data?.title ?? game.title

  // A dialog on the desktop; in Shadow Mode it stays inside the scaled canvas (a modal one would sit outside it).
  useLayoutEffect(() => {
    const element = dialog.current
    if (!element) return
    opener.current = document.activeElement
    if (!element.open) {
      if (tv) element.show()
      else element.showModal()
    }
    tabs.current[tab]?.focus()
    if (!tv) void scaleIn(element)
    return () => {
      if (element.open) element.close()
      if (opener.current instanceof HTMLElement && opener.current.isConnected)
        opener.current.focus()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once, when the window opens
  }, [])

  // Back or Esc closes what is open inside first (a list, the keyboard), then the window.
  const back = () => {
    const root = dialog.current
    const keyboard = root?.querySelector<HTMLElement>(
      '.sh-pw__kb .tv-kb__key--done',
    )
    if (keyboard) {
      keyboard.click()
      return
    }
    const list = root?.querySelector<HTMLElement>(
      '.sh-pw__dd-button[aria-expanded="true"]',
    )
    if (list) {
      list.click()
      list.focus()
      return
    }
    onClose()
  }
  const backRef = useRef(back)
  useEffect(() => {
    backRef.current = back
  })

  // Shadow Mode: inside the page the D-pad stays on the page: Left goes along a row and, from its first item, back to
  // the selected tab (not to whichever tab is nearest, which would change the page), Up and Down stop at its ends.
  useEffect(() => {
    const element = dialog.current
    if (!tv || !element) return
    const onDirection = (event: Event) => {
      const direction = (event as CustomEvent<string>).detail
      const from = document.activeElement
      const pane = element.querySelector('.sh-pw__pane')
      if (
        !(from instanceof HTMLElement) ||
        !pane?.contains(from) ||
        !['left', 'up', 'down'].includes(direction)
      )
        return
      const next = nearest(
        from.getBoundingClientRect(),
        focusables(pane)
          .filter((item) => item !== from)
          .map((value) => ({ value, rect: value.getBoundingClientRect() })),
        direction as 'left' | 'up' | 'down',
      )
      event.preventDefault()
      const target =
        next ??
        (direction === 'left'
          ? element.querySelector<HTMLElement>(
              '.sh-pw__tab[aria-selected="true"]',
            )
          : null)
      if (!target) return
      target.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      target.focus({ preventScroll: true })
    }
    element.addEventListener('tv-direction', onDirection)
    return () => element.removeEventListener('tv-direction', onDirection)
  }, [tv])

  // The arrow keys move between the tabs, as in any tab list.
  const move = (event: KeyboardEvent, at: number) => {
    const step =
      event.key === 'ArrowDown' || event.key === 'ArrowRight'
        ? 1
        : event.key === 'ArrowUp' || event.key === 'ArrowLeft'
          ? -1
          : 0
    if (!step) return
    event.preventDefault()
    const next = TABS[(at + step + TABS.length) % TABS.length]![0]
    setTab(next)
    tabs.current[next]?.focus()
  }

  const primary = game.sources.find(
    (source) => source.gameSourceId === game.preferredSourceId,
  )
  const store = storeLabel(game)
  const drive = /^[A-Za-z]:/.exec(folder.data ?? '')?.[0]
  const installed = game.installations.some((row) => row.state === 'installed')
  const sub = [
    store ?? 'Added by you',
    installed
      ? drive
        ? `Installed on ${drive}`
        : 'Installed'
      : 'Not installed',
    game.playedMs ? `${formatPlaytime(game.playedMs)} played` : null,
  ].filter(Boolean)

  const frame = (
    <dialog
      ref={dialog}
      className={tv ? 'sh-pw sh-pw--tv' : 'sh-pw'}
      aria-label={`${name} · Properties`}
      onCancel={(event) => {
        event.preventDefault()
        backRef.current()
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Tab' || event.defaultPrevented) return
        const items = focusables(event.currentTarget)
        if (items.length === 0) return
        const index = items.indexOf(document.activeElement as HTMLElement)
        if (event.shiftKey && index <= 0) {
          event.preventDefault()
          items.at(-1)!.focus()
        } else if (!event.shiftKey && index === items.length - 1) {
          event.preventDefault()
          items[0]!.focus()
        }
      }}
    >
      <WindowContext.Provider value={{ tv }}>
        <header className="sh-pw__ban">
          <span className="sh-pw__bg" aria-hidden="true">
            {game.heroId ? (
              <CachedArtwork
                id={game.heroId}
                alt=""
                className="sh-pw__bg-image"
                fallback={null}
              />
            ) : null}
          </span>
          <div className="sh-pw__ban-in">
            <span className="sh-pw__cv" aria-hidden="true">
              <CachedArtwork
                id={game.coverId}
                alt=""
                className="sh-pw__cv-image"
                fallback={
                  <ArtFallback
                    title={game.title}
                    heroId={game.heroId}
                    logoId={game.logoId}
                  />
                }
              />
            </span>
            <div className="sh-pw__who">
              <h2>{name}</h2>
              <div className="sh-pw__sub">
                <StoreMark
                  source={(primary ?? game.sources[0])?.sourceTypeId}
                  label={store}
                />
                {sub.join(' · ')}
              </div>
            </div>
            <button
              type="button"
              className="sh-pw__x"
              aria-label="Close"
              onClick={onClose}
            >
              <span aria-hidden="true">✕</span>
            </button>
          </div>
        </header>
        <div className="sh-pw__body">
          <div
            className="sh-pw__nav"
            role="tablist"
            data-nav="vertical"
            aria-orientation="vertical"
            aria-label="Properties"
          >
            {TABS.map(([id, label, icon], at) => (
              <button
                key={id}
                ref={(element) => {
                  tabs.current[id] = element
                }}
                type="button"
                role="tab"
                id={`pw-tab-${id}`}
                aria-selected={tab === id}
                aria-controls="pw-panel"
                tabIndex={tab === id ? 0 : -1}
                data-safe-choice={tab === id || undefined}
                className="sh-pw__tab"
                onClick={() => setTab(id)}
                // Shadow Mode: the page follows the focus, so Down through the list reads each page.
                onFocus={() => {
                  if (tv) setTab(id)
                }}
                onKeyDown={(event) => move(event, at)}
              >
                <Icon name={icon} size={16} aria-hidden="true" />
                {label}
              </button>
            ))}
          </div>
          <div
            className="sh-pw__pane"
            role="tabpanel"
            id="pw-panel"
            aria-labelledby={`pw-tab-${tab}`}
          >
            {tab === 'general' ? (
              <GeneralTab
                game={game}
                details={details.data}
                revision={current}
                folder={folder.isPending ? undefined : (folder.data ?? null)}
              />
            ) : null}
            {tab === 'artwork' ? (
              <ArtworkTab game={game} details={details.data} />
            ) : null}
            {tab === 'launch' ? (
              <LaunchTab game={game} revision={current} folder={folder.data} />
            ) : null}
            {tab === 'time' ? <TimeTab game={game} /> : null}
            {tab === 'match' ? <StoreMatchTab game={game} /> : null}
            {tab === 'advanced' ? (
              <AdvancedTab
                game={game}
                revision={current}
                onClose={onClose}
                onRemove={onRemove}
              />
            ) : null}
          </div>
        </div>
        <footer className="sh-pw__foot">
          <span className="sh-pw__ok">
            <i aria-hidden="true" />
            Changes save as you make them
          </span>
          {tv ? (
            <TvHints
              hints={[
                { action: 'confirm', label: 'Select' },
                { action: 'back', label: 'Close' },
              ]}
            />
          ) : (
            <button type="button" className="sh-pw__btn" onClick={onClose}>
              Close
            </button>
          )}
        </footer>
        <button
          type="button"
          hidden
          data-couch-back
          tabIndex={-1}
          onClick={() => backRef.current()}
        >
          Cancel
        </button>
      </WindowContext.Provider>
    </dialog>
  )
  return tv ? (
    <>
      <div className="sh-pw-scrim" aria-hidden="true" />
      {frame}
    </>
  ) : (
    frame
  )
}
