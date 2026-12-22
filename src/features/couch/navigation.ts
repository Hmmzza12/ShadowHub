import { nearest } from '@/features/controller/spatial'
import type { Direction } from '@/features/controller/input'

export const MODE_EVENT = 'shadow-couch-mode'
/** What the mode event carries: on or off, and the Shadow Mode page to open instead of Home. */
export interface ModeRequest {
  fullscreen: boolean
  page?: '/tv/profile'
}
export function requestCouchMode(
  fullscreen: boolean,
  page?: ModeRequest['page'],
) {
  window.dispatchEvent(
    new CustomEvent<ModeRequest>(MODE_EVENT, { detail: { fullscreen, page } }),
  )
}
export function eraseLast(value: string) {
  const parts = [
    ...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(
      value,
    ),
  ]
  return parts.length ? value.slice(0, parts.at(-1)!.index) : ''
}
export function gridLayout(width: number) {
  const columns = Math.max(1, Math.floor(width / 220))
  const cardWidth = (width - (columns - 1) * 20) / columns
  return { columns, cardWidth, rowHeight: Math.round(cardWidth * 1.3) + 100 }
}
export function gridNeighbor(
  index: number,
  count: number,
  width: number,
  direction: Direction,
) {
  const { columns, cardWidth, rowHeight } = gridLayout(width)
  const rect = (i: number) => ({
    left: (i % columns) * (cardWidth + 20),
    top: Math.floor(i / columns) * rowHeight,
    width: cardWidth,
    height: rowHeight - 20,
  })
  const candidates = new Set([
    index - 1,
    index + 1,
    index - columns,
    index + columns,
    count - 1,
  ])
  // Do not wrap horizontally or jump to a distant final row when at an edge.
  return nearest(
    rect(index),
    [...candidates]
      .filter(
        (i) =>
          i >= 0 &&
          i < count &&
          i !== index &&
          (direction === 'left' || direction === 'right'
            ? Math.floor(i / columns) === Math.floor(index / columns)
            : Math.abs(
                Math.floor(i / columns) - Math.floor(index / columns),
              ) === 1),
      )
      .map((value) => ({ value, rect: rect(value) })),
    direction,
  )
}
