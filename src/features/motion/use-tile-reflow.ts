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
) {
  const signature = items
    .slice(0, SIGNATURE)
    .map((item) => item.id)
    .join('|')
  const last = useRef<string | null>(null)
  const before = useRef<TileSnapshot | null>(null)
  useLayoutEffect(() => {
    const element = container.current
    if (!element || !motionAllowed()) {
      last.current = signature
      before.current = null
      return
    }
    if (last.current !== null && last.current !== signature && before.current)
      reflowTiles(element, before.current)
    last.current = signature
    before.current = snapshotTiles(element)
  })
}
