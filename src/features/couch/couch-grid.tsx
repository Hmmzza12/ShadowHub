import { useEffect, useRef, useState } from 'react'
import type { LibraryItem } from '@/lib/ipc'
import { CachedArtwork } from '@/features/library/cached-artwork'
import type { Direction } from '@/features/controller/input'
import { gridLayout, gridNeighbor } from './navigation'
export function CouchGrid({
  items,
  total,
  fetching,
  loadMore,
  open,
  remember,
  restoreId,
}: {
  items: LibraryItem[]
  total: number
  fetching: boolean
  loadMore: () => void
  open: (id: string) => void
  remember: (id: string) => void
  restoreId?: string
}) {
  const scroller = useRef<HTMLDivElement>(null)
  const [viewport, setViewport] = useState({ width: 1000, height: 620, top: 0 })
  const pending = useRef<number | null>(null)
  const restored = useRef(false)
  const { columns, rowHeight } = gridLayout(viewport.width)
  const start = Math.max(0, Math.floor(viewport.top / rowHeight) - 2)
  const end = Math.min(
    Math.ceil(items.length / columns),
    Math.ceil((viewport.top + viewport.height) / rowHeight) + 2,
  )
  useEffect(() => {
    const node = scroller.current
    if (!node || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(([entry]) => {
      if (entry)
        setViewport((v) => ({
          ...v,
          width: Math.max(180, entry.contentRect.width - 12),
          height: entry.contentRect.height,
        }))
    })
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    if (
      items.length < total &&
      !fetching &&
      (end * columns >= items.length - columns ||
        (pending.current !== null && pending.current >= items.length))
    )
      loadMore()
  }, [end, columns, items.length, total, fetching, loadMore])
  useEffect(() => {
    const node = scroller.current
    if (!node) return
    const focusIndex = (index: number) => {
      pending.current = index
      const top = Math.floor(index / columns) * rowHeight
      if (
        top < node.scrollTop ||
        top + rowHeight > node.scrollTop + viewport.height
      ) {
        node.scrollTop = top
        setViewport((v) => ({ ...v, top }))
      }
      node
        .querySelector<HTMLElement>(`[data-tile-index="${index}"]`)
        ?.focus({ preventScroll: true })
    }
    const direction = (event: Event) => {
      const target = event.target as HTMLElement
      const index = Number(target.dataset.tileIndex)
      if (!Number.isInteger(index)) return
      const next = gridNeighbor(
        index,
        total,
        viewport.width,
        (event as CustomEvent<Direction>).detail,
      )
      if (next !== undefined) {
        event.preventDefault()
        focusIndex(next)
        if (next >= items.length && !fetching) loadMore()
      }
    }
    node.addEventListener('couch-grid-direction', direction, true)
    const page = (event: Event) => {
      const focused = document.activeElement as HTMLElement | null
      const current = Number(focused?.dataset.tileIndex ?? start * columns)
      focusIndex(
        Math.max(
          0,
          Math.min(
            total - 1,
            current +
              (event as CustomEvent<number>).detail *
                columns *
                Math.max(1, Math.floor(viewport.height / rowHeight)),
          ),
        ),
      )
    }
    node.addEventListener('couch-grid-page', page)
    if (!restored.current && restoreId && items.length) {
      const index = items.findIndex((i) => i.id === restoreId)
      if (index >= 0) {
        restored.current = true
        focusIndex(index)
      } else if (items.length === total) restored.current = true
      else if (!fetching) loadMore()
    }
    const frame = requestAnimationFrame(() => {
      if (pending.current !== null) {
        const target = node.querySelector<HTMLElement>(
          `[data-tile-index="${pending.current}"]`,
        )
        if (target) {
          target.focus({ preventScroll: true })
          pending.current = null
        }
      }
    })
    return () => {
      node.removeEventListener('couch-grid-direction', direction, true)
      node.removeEventListener('couch-grid-page', page)
      cancelAnimationFrame(frame)
    }
  }, [
    columns,
    rowHeight,
    viewport.width,
    viewport.height,
    viewport.top,
    start,
    items,
    total,
    fetching,
    loadMore,
    restoreId,
  ])
  return (
    <div
      ref={scroller}
      className="couch-grid"
      role="region"
      aria-label="Couch game library"
      onScroll={(e) => {
        const top = e.currentTarget.scrollTop
        setViewport((v) => ({ ...v, top }))
      }}
    >
      <div
        style={{
          height: Math.ceil(total / columns) * rowHeight,
          position: 'relative',
        }}
      >
        {Array.from(
          { length: Math.max(0, end - start) },
          (_, offset) => start + offset,
        ).map((row) => (
          <div
            className="couch-grid-row"
            key={row}
            style={{
              top: row * rowHeight,
              height: rowHeight - 20,
              gridTemplateColumns: `repeat(${columns},minmax(0,1fr))`,
            }}
          >
            {items
              .slice(row * columns, (row + 1) * columns)
              .map((item, column) => (
                <button
                  key={item.id}
                  className="couch-tile"
                  data-tile-index={row * columns + column}
                  onFocus={() => remember(item.id)}
                  onClick={() => open(item.id)}
                  aria-label={`${item.title}${item.favorite ? ', favorite' : ''}`}
                >
                  <span className="couch-cover">
                    <CachedArtwork id={item.coverId} alt="" />
                  </span>
                  <strong>{item.title}</strong>
                  <span>
                    {item.favorite ? '★ · ' : ''}
                    {item.installations.some((i) => i.state === 'installed')
                      ? 'Installed'
                      : 'Not installed'}
                    {item.collectionStatus
                      ? ` · ${item.collectionStatus === 'wanted' ? 'Wishlist' : item.collectionStatus}`
                      : ''}
                  </span>
                </button>
              ))}
          </div>
        ))}
      </div>
      {fetching && <p role="status">Loading more games…</p>}
    </div>
  )
}
