/** Space kept between a menu and its button, and between a menu and the window's edge. */
const GAP = 6
const EDGE = 8
const MAX_HEIGHT = 320

/**
 * Places an open menu next to its button in window coordinates: below it, or above it when
 * there is more room there; never past the window's edges.
 */
export function placeMenu(
  anchor: Pick<DOMRect, 'top' | 'bottom' | 'left' | 'right'>,
  menu: { width: number; height: number },
  view: { width: number; height: number },
  align: 'start' | 'end',
) {
  const natural = Math.min(menu.height, MAX_HEIGHT)
  const below = view.height - anchor.bottom - GAP - EDGE
  const above = anchor.top - GAP - EDGE
  const down = natural <= below || below >= above
  const room = Math.max(0, down ? below : above)
  const height = Math.min(natural, room)
  const top = down ? anchor.bottom + GAP : anchor.top - GAP - height
  const wanted = align === 'end' ? anchor.right - menu.width : anchor.left
  const left = Math.max(EDGE, Math.min(wanted, view.width - menu.width - EDGE))
  return {
    placement: down ? ('bottom' as const) : ('top' as const),
    top,
    left,
    maxHeight: Math.min(MAX_HEIGHT, room),
  }
}
