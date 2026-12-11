import { useLayoutEffect, useRef, type RefObject } from 'react'
import { motionAllowed } from './motion'
import { reflowTiles, snapshotTiles, type TileSnapshot } from './pack-1'

/** How many of the first games decide whether the list changed (a page appended at the end does not). */
const SIGNATURE = 40

/**
 * D66 (3): when the games a grid shows change (a filter, a sort, a search) the tiles that stay slide
 * to their new places and the new ones fade in. It remembers where tiles were after every commit and
 * plays nothing the first time, when only more games were appended, or while motion is off.
 */
export function useTileReflow(
  container: RefObject<HTMLElement | null>,
  items: ReadonlyArray<{ id: string }>,
  /** A different list altogether (another tab): the change is recorded, not animated. */
  resetKey?: string,
) {
  const signature = items
    .slice(0, SIGNATURE)
    .map((item) => item.id)
    .join('|')
  const last = useRef<string | null>(null)
  const lastReset = useRef(resetKey)
  const before = useRef<TileSnapshot | null>(null)
  const took = useRef(0)
  useLayoutEffect(() => {
    const element = container.current
    if (!element || !motionAllowed()) {
      last.current = signature
      before.current = null
      return
    }
    const reset = lastReset.current !== resetKey
    lastReset.current = resetKey
    const changed =
      !reset && last.current !== null && last.current !== signature
    if (changed && before.current) reflowTiles(element, before.current)
    last.current = signature
    // Positions are kept relative to the content, so a snapshot a moment old is as good as a new one;
    // reading every tile's rectangle on each render (scrolling renders a lot) is not needed.
    const now = performance.now()
    if (changed || reset || !before.current || now - took.current > 250) {
      before.current = snapshotTiles(element)
      took.current = now
    }
  })
}
