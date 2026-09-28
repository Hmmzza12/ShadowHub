import { useEffect, useMemo, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import type { LibraryItem } from '@/lib/ipc'
import { CachedArtwork } from './cached-artwork'

interface LibraryGridProps {
  onInspect?: (game: LibraryItem) => void
  selectedIds?: string[]
  onSelect?: (game: LibraryItem) => void
  items: LibraryItem[]
  total: number
  hasNextPage: boolean
  isFetchingNextPage: boolean
  fetchNextPage: () => void
}

const ROW_HEIGHT = 372

export function LibraryGrid({
  items,
  total,
  hasNextPage,
  isFetchingNextPage,
  fetchNextPage,
  selectedIds = [],
  onSelect,
  onInspect,
}: LibraryGridProps) {
  const scroller = useRef<HTMLDivElement>(null)
  const [columns, setColumns] = useState(4)

  useEffect(() => {
    const element = scroller.current
    if (!element || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(([entry]) => {
      const width = entry?.contentRect.width ?? 0
      setColumns(
        width >= 1040
          ? 6
          : width >= 820
            ? 5
            : width >= 620
              ? 4
              : width >= 400
                ? 3
                : 2,
      )
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const rowCount = Math.ceil(total / columns)
  // TanStack Virtual intentionally exposes mutable measurement functions.
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count: rowCount,
    getScrollElement: () => scroller.current,
    estimateSize: () => ROW_HEIGHT,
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

  return (
    <div
      className="library-scroller"
      ref={scroller}
      role="region"
      aria-label="Game library"
      tabIndex={0}
    >
      <div
        className="virtual-canvas"
        style={{ height: virtualizer.getTotalSize() }}
      >
        {rows.map((row) => (
          <div
            className="virtual-row"
            key={row.key}
            style={{
              gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
              transform: `translateY(${row.start}px)`,
            }}
          >
            {row.items.map((item) => (
              <GameCard
                item={item}
                key={item.id}
                selected={selectedIds.includes(item.id)}
                onSelect={onSelect}
                onInspect={onInspect}
              />
            ))}
          </div>
        ))}
      </div>
      {isFetchingNextPage ? (
        <span className="loading-more" role="status">
          Loading more games
        </span>
      ) : null}
    </div>
  )
}

function GameCard({
  item,
  selected,
  onSelect,
  onInspect,
}: {
  item: LibraryItem
  selected: boolean
  onSelect?: (game: LibraryItem) => void
  onInspect?: (game: LibraryItem) => void
}) {
  const installed = item.installations.some(
    (installation) => installation.state === 'installed',
  )
  const owned = item.sources.some((source) => source.ownership === 'owned')

  return (
    <article
      className="game-card"
      data-game-card
      tabIndex={0}
      aria-label={`${item.title}. ${installed ? 'Installed' : 'Not installed'}.`}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return
        if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return
        const cards = Array.from(
          document.querySelectorAll<HTMLElement>('[data-game-card]'),
        )
        const index = cards.indexOf(event.currentTarget)
        const next = event.key === 'ArrowRight' ? index + 1 : index - 1
        cards[next]?.focus()
      }}
    >
      <div className="cover-placeholder">
        <CachedArtwork id={item.coverId} alt={item.title} />
      </div>
      <div className="game-card-body">
        {onSelect ? (
          <label className="game-select">
            <input
              type="checkbox"
              checked={selected}
              onChange={() => onSelect(item)}
              aria-label={`Select ${item.title}`}
            />{' '}
            Select
          </label>
        ) : null}
        <h2 title={item.title}>{item.title}</h2>
        <div className="badge-row" aria-label="Sources">
          {item.sources.slice(0, 2).map((source) => (
            <span
              className="source-badge"
              key={source.gameSourceId}
              title={source.sourceLabel}
            >
              {source.sourceLabel}
            </span>
          ))}
          {item.sources.length > 2 && onInspect ? (
            <button
              type="button"
              className="source-badge"
              onClick={() => onInspect(item)}
              aria-label={`Show all ${item.sources.length} sources for ${item.title}`}
            >
              +{item.sources.length - 2}
            </button>
          ) : null}
        </div>
        <p className="game-state">
          {item.favorite ? 'Favorite · ' : ''}
          {installed ? 'Installed' : 'Not installed'}
          {owned ? ' / Owned' : ''}
          {item.collectionStatus
            ? ` · ${item.collectionStatus === 'wanted' ? 'Wishlist' : item.collectionStatus}`
            : ''}
        </p>
        {onInspect ? (
          <button
            type="button"
            className="text-action"
            onClick={() => onInspect(item)}
            aria-label={`Sources for ${item.title}`}
          >
            {item.sources.length}{' '}
            {item.sources.length === 1 ? 'source' : 'sources'} / Details
          </button>
        ) : null}
      </div>
    </article>
  )
}
