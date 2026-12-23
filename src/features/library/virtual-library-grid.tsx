import { useIsStudio } from '@/features/appearance/appearance-context'
import { useQueryClient } from '@tanstack/react-query'
import { staggerFade } from '@/features/motion/moments'
import { tiltCover, untiltCover } from '@/features/motion/pack-1'
import { rememberCover } from '@/features/motion/pack-2'
import { startCoverDrag } from './cover-drag'
import { DetailStrip } from '@/components/library/detail-strip'
import { useUiPreferencesQuery } from '@/features/settings/ui-preferences'
import { useTileReflow } from '@/features/motion/use-tile-reflow'
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
} from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import type { LaunchStatus, LibraryItem } from '@/lib/ipc'
import type { LibraryLayout } from '@/lib/appearance-ipc'
import { GameArt } from '@/components/library/game-art'
import { LandscapeArt } from '@/components/library/landscape-art'
import { SaveStatus } from '@/components/library/save-status'
import { StoreMark } from '@/components/library/store-mark'
import {
  formatPlaytime,
  notReadyWords,
  launchStateFor,
  minutesSince,
  preferredSource,
  storeLabel,
} from '@/components/library/game-text'
import { ago } from '@/features/shell/shell-data'
import '@/components/library/library.css'
import { usePrioritizeArt } from './library-data'

interface LibraryGridProps {
  layout?: LibraryLayout
  /** Smallest tile width in the grid. */
  tileSize?: number
  /** D45 AU1 (Aurora): 16:9 cards with the title on the art instead of 2:3 covers. */
  landscape?: boolean
  items: LibraryItem[]
  total: number
  hasNextPage: boolean
  isFetchingNextPage: boolean
  fetchNextPage: () => void
  /** The game shown in the detail pane. */
  selectedId?: string | null
  /** A game to bring into view once the list has it (an Undo); nothing moves while it is in view already. */
  revealId?: string | null
  onRevealed?: () => void
  /** Focus or a click shows a game in the detail pane. */
  onSelect?: (game: LibraryItem) => void
  /** Games picked for a merge (Ctrl+click or Space). */
  checkedIds?: string[]
  onToggleCheck?: (game: LibraryItem) => void
  /** Enter or a double-click opens the full details. */
  onOpen?: (game: LibraryItem) => void
  launches?: LaunchStatus[]
  now?: number
}

const GRID_GAP_COLUMN = 18
const GRID_GAP_ROW = 22
/** Title (20) + 2 + caption (17) under the 8 px gap below the art. */
const TILE_TEXT = 8 + 20 + 2 + 17
/** D68: the strip under a Detailed cover: one line of 12 px text, a thin bar and its padding. */
const STRIP = 44
/** Landscape cards are this much wider than the cover size setting. */
const LANDSCAPE_SCALE = 1.4
const LIST_GAP = 4
const LIST_ROW = { detailed_list: 72, compact_list: 48 } as const

export function LibraryGrid({
  layout = 'cover_grid',
  tileSize = 180,
  landscape = false,
  items,
  total,
  hasNextPage,
  isFetchingNextPage,
  fetchNextPage,
  selectedId = null,
  revealId = null,
  onRevealed,
  onSelect,
  checkedIds = [],
  onToggleCheck,
  onOpen,
  launches,
  now = Date.now(),
}: LibraryGridProps) {
  const scroller = useRef<HTMLDivElement>(null)
  const [scrollerWidth, setScrollerWidth] = useState(960)
  const grid = layout === 'cover_grid'
  const wide = grid && landscape
  const minTile = wide ? Math.round(tileSize * LANDSCAPE_SCALE) : tileSize

  const availableWidth = Math.max(240, scrollerWidth)
  const columns = grid
    ? Math.max(
        1,
        Math.floor(
          (availableWidth + GRID_GAP_COLUMN) / (minTile + GRID_GAP_COLUMN),
        ),
      )
    : 1
  const tileWidth = grid
    ? (availableWidth - (columns - 1) * GRID_GAP_COLUMN) / columns
    : availableWidth
  const gap = grid ? GRID_GAP_ROW : LIST_GAP
  // D68 (I9): Settings › Appearance › Library: Clean (default) or Detailed.
  const tiles = useUiPreferencesQuery().data?.libraryTiles
  const detailed = grid && tiles === 'detailed'
  const rowHeight = wide
    ? Math.round((tileWidth * 9) / 16) + (detailed ? STRIP : 0) + gap
    : grid
      ? Math.round(tileWidth * 1.5) + TILE_TEXT + (detailed ? STRIP : 0) + gap
      : LIST_ROW[layout] + gap

  useEffect(() => {
    const element = scroller.current
    if (!element || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(([entry]) => {
      setScrollerWidth(entry?.contentRect.width ?? 0)
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  // D54: the first time items arrive they fade in 20 ms apart (never again on scroll or filter).
  const faded = useRef(false)
  const itemCount = items.length
  useEffect(() => {
    if (faded.current || itemCount === 0) return
    faded.current = true
    requestAnimationFrame(() =>
      staggerFade(
        scroller.current?.querySelectorAll<HTMLElement>('.sh-tile, .sh-row') ??
          [],
      ),
    )
  }, [itemCount])

  const rowCount = Math.ceil(total / columns)
  // TanStack Virtual intentionally exposes mutable measurement functions.
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count: rowCount,
    getScrollElement: () => scroller.current,
    estimateSize: () => rowHeight,
    overscan: 2,
    useFlushSync: false,
    initialRect: { width: 960, height: 640 },
    observeElementRect: (_instance, callback) => {
      const element = scroller.current
      callback({
        width: element?.clientWidth || 960,
        height: element?.clientHeight || 640,
      })
      if (!element || typeof ResizeObserver === 'undefined') return undefined
      const observer = new ResizeObserver(([entry]) => {
        callback({
          width: entry?.contentRect.width || 960,
          height: entry?.contentRect.height || 640,
        })
      })
      observer.observe(element)
      return () => observer.disconnect()
    },
  })
  const virtualRows = virtualizer.getVirtualItems()
  const lastRow = virtualRows.at(-1)?.index ?? 0

  useEffect(() => {
    virtualizer.measure()
  }, [layout, rowHeight, virtualizer])

  useEffect(() => {
    if (!revealId) return
    const at = items.findIndex((item) => item.id === revealId)
    if (at < 0) return
    virtualizer.scrollToIndex(Math.floor(at / columns), { align: 'auto' })
    onRevealed?.()
  }, [columns, items, onRevealed, revealId, virtualizer])

  useEffect(() => {
    const loadedRows = Math.ceil(items.length / columns)
    if (
      hasNextPage &&
      !isFetchingNextPage &&
      lastRow >= Math.max(0, loadedRows - 2)
    ) {
      fetchNextPage()
    }
  }, [
    columns,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
    items.length,
    lastRow,
  ])

  const rows = useMemo(
    () =>
      virtualRows.map((row) => ({
        ...row,
        items: items.slice(row.index * columns, row.index * columns + columns),
      })),
    [columns, items, virtualRows],
  )

  usePrioritizeArt(rows.flatMap((row) => row.items.map((item) => item.id)))
  // D66 (3): a filter or sort that changes the games shown moves the tiles that stay and fades in the new ones.
  useTileReflow(scroller, items)

  return (
    <div
      className="sh-library-scroller"
      ref={scroller}
      role="region"
      aria-label="Game library"
      data-layout={layout}
      data-landscape={wide || undefined}
    >
      <div
        className="sh-virtual-canvas"
        style={{ height: virtualizer.getTotalSize() }}
      >
        {rows.map((row) => (
          <div
            className="sh-virtual-row"
            key={row.key}
            style={{
              gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
              columnGap: grid ? GRID_GAP_COLUMN : 0,
              transform: `translateY(${row.start}px)`,
              height: row.size - gap,
            }}
          >
            {row.items.map((item) => (
              <GameCard
                item={item}
                key={item.id}
                layout={layout}
                landscape={wide}
                detailed={detailed}
                columns={columns}
                ordinal={row.index * columns + row.items.indexOf(item) + 1}
                selected={item.id === selectedId}
                checked={checkedIds.includes(item.id)}
                onSelect={onSelect}
                onToggleCheck={onToggleCheck}
                onOpen={onOpen}
                launches={launches}
                now={now}
              />
            ))}
          </div>
        ))}
      </div>
      {isFetchingNextPage ? (
        <span className="sr-only" role="status">
          Loading more games
        </span>
      ) : null}
    </div>
  )
}

/** The words under a tile: what is happening now, else install state, else the save status. */
function Caption({
  item,
  launches,
  now,
  inList,
  hideNotInstalled = false,
}: {
  item: LibraryItem
  launches?: LaunchStatus[]
  now: number
  inList: boolean
  /** D68: the Detailed library says "Not installed" on the art instead. */
  hideNotInstalled?: boolean
}) {
  const launch = launchStateFor(item.id, launches)
  if (launch?.kind === 'running') {
    const minutes = minutesSince(launch.startedAt, now)
    return (
      <span className="sh-caption sh-caption--now">
        Playing now{minutes === null ? '' : ` · ${minutes} min`}
      </span>
    )
  }
  if (launch?.kind === 'starting')
    return <span className="sh-caption sh-caption--now">Starting…</span>
  const notReady = notReadyWords(item)
  if (notReady) {
    if (hideNotInstalled) return null
    const store = storeLabel(item)
    return (
      <span className="sh-caption">
        {inList && store ? `${store} · ` : ''}
        {notReady}
      </span>
    )
  }
  const store = storeLabel(item)
  const more = item.sources.length > 1 ? ` +${item.sources.length - 1}` : ''
  return (
    <SaveStatus
      className="sh-caption"
      status={item.saveStatus ?? 'local'}
      store={store ? `${store}${more}` : null}
    />
  )
}

function GameCard({
  item,
  layout,
  landscape,
  detailed,
  columns,
  ordinal,
  selected,
  checked,
  onSelect,
  onToggleCheck,
  onOpen,
  launches,
  now,
}: {
  item: LibraryItem
  layout: LibraryLayout
  landscape: boolean
  /** D68: the Detailed library's strip under the art. */
  detailed: boolean
  columns: number
  /** Position in the list (Studio's track number). */
  ordinal: number
  selected: boolean
  checked: boolean
  onSelect?: (game: LibraryItem) => void
  onToggleCheck?: (game: LibraryItem) => void
  onOpen?: (game: LibraryItem) => void
  launches?: LaunchStatus[]
  now: number
}) {
  const grid = layout === 'cover_grid'
  // D56: in Studio a list is a track list with columns; the grid stays the grid.
  const studio = useIsStudio() && !grid
  const notReady = notReadyWords(item)
  const installed = notReady === null
  const running = launchStateFor(item.id, launches)?.kind === 'running'
  const store = storeLabel(item)
  const status = running
    ? 'Playing now'
    : installed
      ? `${store ? `${store}, ` : ''}installed`
      : notReady

  // D66 (14): the cover that was pressed is remembered, to fly into the game page and back.
  const open = (card: HTMLElement) => {
    // A portrait tile's cover is its `.sh-art`; a landscape tile (Aurora) has `.sh-landscape`: the pressed tile's own picture.
    rememberCover(
      item.id,
      card.querySelector<HTMLElement>('.sh-art, .sh-landscape'),
    )
    onOpen?.(item)
  }
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.target !== event.currentTarget) return
    if (event.key === 'Enter') {
      event.preventDefault()
      open(event.currentTarget)
      return
    }
    if (event.key === ' ') {
      event.preventDefault()
      onToggleCheck?.(item)
      return
    }
    const offsets: Partial<Record<string, number>> = grid
      ? { ArrowRight: 1, ArrowLeft: -1, ArrowDown: columns, ArrowUp: -columns }
      : { ArrowDown: 1, ArrowUp: -1 }
    const offset = offsets[event.key]
    if (offset === undefined) return
    event.preventDefault()
    const cards = Array.from(
      document.querySelectorAll<HTMLElement>('[data-game-card]'),
    )
    const next = cards[cards.indexOf(event.currentTarget) + offset]
    if (!next) return
    // D74: to the nearest edge, with the scroller's scroll padding for the ring, and then focus: the ring
    // is the tile's own, so it goes where the tile goes, and a quick run of presses ends on the last tile.
    next.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
    next.focus({ preventScroll: true })
  }
  // A click selects too: focus does not always move (for example while the window is inactive).
  const onClick = (event: MouseEvent<HTMLElement>) => {
    if (event.ctrlKey || event.metaKey) onToggleCheck?.(item)
    else onSelect?.(item)
  }

  // D87: the store's own mark on a tile (not on a row's small picture), with a green dot while the game is
  // installed; a game that is not installed has the mark alone. It is what the old "Ready" pill said, and
  // more: where the game comes from.
  const source = preferredSource(item)
  const mark =
    (grid || landscape) && source ? (
      <span className="sh-art__mark" data-installed={installed || undefined}>
        {installed ? (
          <i className="sh-art__mark-dot" aria-hidden="true" />
        ) : null}
        <StoreMark source={source.sourceTypeId} label={source.sourceLabel} />
      </span>
    ) : null
  const label = running ? (
    <span className="sh-art__badge">
      <span className="sh-art__badge-dot" aria-hidden="true" />
      Playing
    </span>
  ) : detailed && !installed ? (
    // D68: a label on the art only for what is unusual; "Ready" is never one.
    <span className="sh-art__badge">{notReady}</span>
  ) : null
  const badge = (
    <>
      {mark ? (
        <span className="sh-art__tags">
          {mark}
          {label}
        </span>
      ) : (
        label
      )}
      {checked ? (
        <span className="sh-art__check" aria-hidden="true">
          ✓
        </span>
      ) : null}
    </>
  )

  // D66 (12): on the desktop the cover tilts towards the mouse while it moves over it (not by touch).
  const client = useQueryClient()
  // D66 (27): a cover can be dragged onto a collection in the sidebar (a mouse only).
  const pressed = (event: PointerEvent<HTMLElement>) => {
    if (event.pointerType !== 'mouse' || event.button !== 0) return
    const art = event.currentTarget.querySelector<HTMLElement>('.sh-art')
    if (art)
      startCoverDrag(event, { id: item.id, title: item.title }, art, client)
  }
  const tiltOnHover = (event: PointerEvent<HTMLElement>) => {
    if (event.pointerType !== 'mouse') return
    const art = event.currentTarget.querySelector<HTMLElement>('.sh-art')
    if (art) tiltCover(art, { x: event.clientX, y: event.clientY })
  }
  const untiltOnLeave = (event: PointerEvent<HTMLElement>) => {
    const art = event.currentTarget.querySelector<HTMLElement>('.sh-art')
    if (art) untiltCover(art)
  }

  return (
    <article
      className={
        landscape
          ? 'sh-tile sh-tile--landscape'
          : grid
            ? 'sh-tile'
            : studio
              ? 'sh-row sh-row--studio'
              : 'sh-row'
      }
      data-game-card
      data-flip={item.id}
      tabIndex={0}
      aria-label={`${item.title}. ${status}.${checked ? ' Picked for merging.' : ''}`}
      aria-current={selected ? 'true' : undefined}
      data-checked={checked || undefined}
      onFocus={() => onSelect?.(item)}
      onClick={onClick}
      onDoubleClick={(event) => open(event.currentTarget)}
      onKeyDown={onKeyDown}
      onPointerDown={grid ? pressed : undefined}
      onPointerMove={grid ? tiltOnHover : undefined}
      onPointerLeave={grid ? untiltOnLeave : undefined}
    >
      {landscape ? (
        <>
          <LandscapeArt
            gameId={item.id}
            coverId={item.coverId}
            title={item.title}
            greyed={!installed}
            badge={badge}
          >
            <div className="sh-tile__title" title={item.title}>
              {item.title}
            </div>
            <Caption
              item={item}
              launches={launches}
              now={now}
              inList={false}
              hideNotInstalled={detailed}
            />
          </LandscapeArt>
          {detailed ? <DetailStrip item={item} /> : null}
        </>
      ) : grid ? (
        <>
          <GameArt
            coverId={item.coverId}
            heroId={item.heroId}
            logoId={item.logoId}
            title={item.title}
            greyed={!installed}
            badge={badge}
          />
          {detailed ? <DetailStrip item={item} /> : null}
          <div className="sh-tile__title" title={item.title}>
            {item.title}
          </div>
          <Caption
            item={item}
            launches={launches}
            now={now}
            inList={false}
            hideNotInstalled={detailed}
          />
        </>
      ) : studio ? (
        <>
          <span className="sh-row__no" aria-hidden="true">
            {selected ? '▸' : String(ordinal).padStart(2, '0')}
          </span>
          <GameArt
            className="sh-row__art"
            coverId={item.coverId}
            heroId={item.heroId}
            logoId={item.logoId}
            title={item.title}
            greyed={!installed}
            badge={badge}
          />
          <div className="sh-row__main">
            <div className="sh-row__title" title={item.title}>
              {item.title}
            </div>
            <Caption item={item} launches={launches} now={now} inList />
          </div>
          <div className="sh-row__store">{storeLabel(item) ?? '—'}</div>
          <div className="sh-row__num">
            {item.playedMs ? formatPlaytime(item.playedMs) : '—'}
          </div>
          <div className="sh-row__meta">
            {item.lastPlayedAt ? ago(item.lastPlayedAt, now) : 'Never'}
          </div>
          <div className="sh-row__saves">
            {item.saveStatus ? <SaveStatus status={item.saveStatus} /> : '—'}
          </div>
        </>
      ) : (
        <>
          {layout === 'detailed_list' ? (
            <GameArt
              className="sh-row__art"
              coverId={item.coverId}
              heroId={item.heroId}
              logoId={item.logoId}
              title={item.title}
              greyed={!installed}
              badge={checked ? badge : null}
            />
          ) : (
            <span className="sh-row__check" aria-hidden="true">
              {checked ? '✓' : ''}
            </span>
          )}
          <div className="sh-row__main">
            <div className="sh-row__title" title={item.title}>
              {item.title}
            </div>
            <Caption item={item} launches={launches} now={now} inList />
          </div>
          <div className="sh-row__meta">
            {item.lastPlayedAt
              ? `Played ${ago(item.lastPlayedAt, now)}`
              : 'Never played'}
          </div>
          <div className="sh-row__meta sh-row__meta--time">
            {item.playedMs ? formatPlaytime(item.playedMs) : ''}
          </div>
        </>
      )}
    </article>
  )
}
