/**
 * D74: the arithmetic of the focus ring that slides between Shadow Mode's tiles (pack-1's `glideRing`).
 * Boxes are in screen pixels unless a function says "content". Nothing here touches the page, so the
 * numbers can be tested without a layout.
 */

export interface Box {
  x: number
  y: number
  width: number
  height: number
}

/** A scroller as its tiles see it: where its visible area is on the screen, and how far it has scrolled. */
export interface Scroller {
  view: Box
  scrollLeft: number
  scrollTop: number
}

/** D54: the focused tile's art settles at 1.06 of its size, and the ring is drawn around that. */
export const FOCUS_SCALE = 1.06

/** The ring's offset: how far the art's box is grown on each side, as a share of the box. */
export const RING_GROWTH = (FOCUS_SCALE - 1) / 2

/**
 * The ring's box for a tile's art at rest: the art's box grown about its centre by the focus scale. The
 * art is drawn at that scale when it has focus, so this is the box the real ring has once the tile has
 * settled, whatever the tile looked like a moment before.
 */
export function ringBox(art: Box, scale: number = FOCUS_SCALE): Box {
  const growX = (art.width * (scale - 1)) / 2
  const growY = (art.height * (scale - 1)) / 2
  return {
    x: art.x - growX,
    y: art.y - growY,
    width: art.width * scale,
    height: art.height * scale,
  }
}

/**
 * The box a tile's art has at rest, from the box it is drawn in now and the scale it is drawn at (a tile
 * that is springing up, or settling back, is bigger than at rest). Its centre does not move with the scale.
 */
export function atRest(drawn: Box, scale: number): Box {
  if (!(scale > 0) || scale === 1) return drawn
  const width = drawn.width / scale
  const height = drawn.height / scale
  return {
    x: drawn.x + (drawn.width - width) / 2,
    y: drawn.y + (drawn.height - height) / 2,
    width,
    height,
  }
}

/** A box in the scroller's content (its top left corner at 0, 0, scrolling with it) from a screen box. */
export function toContent(box: Box, scroller: Scroller): Box {
  return {
    ...box,
    x: box.x - scroller.view.x + scroller.scrollLeft,
    y: box.y - scroller.view.y + scroller.scrollTop,
  }
}

/** A box on the screen from a box in the scroller's content, at the scroll position it has now. */
export function fromContent(box: Box, scroller: Scroller): Box {
  return {
    ...box,
    x: box.x + scroller.view.x - scroller.scrollLeft,
    y: box.y + scroller.view.y - scroller.scrollTop,
  }
}

/** Whether `inner` lies wholly inside `outer` (a pixel of slack for rounding). */
export function isWithin(inner: Box, outer: Box, slack = 1): boolean {
  return (
    inner.x >= outer.x - slack &&
    inner.y >= outer.y - slack &&
    inner.x + inner.width <= outer.x + outer.width + slack &&
    inner.y + inner.height <= outer.y + outer.height + slack
  )
}

/** The part two boxes share (a zero-size box when they do not meet). */
export function intersect(a: Box, b: Box): Box {
  const x = Math.max(a.x, b.x)
  const y = Math.max(a.y, b.y)
  const right = Math.min(a.x + a.width, b.x + b.width)
  const bottom = Math.min(a.y + a.height, b.y + b.height)
  return {
    x,
    y,
    width: Math.max(0, right - x),
    height: Math.max(0, bottom - y),
  }
}

/** A box part of the way from one to another; `progress` past 1 overshoots, as a springy glide does. */
export function between(from: Box, to: Box, progress: number): Box {
  const mix = (a: number, b: number) => a + (b - a) * progress
  return {
    x: mix(from.x, to.x),
    y: mix(from.y, to.y),
    width: mix(from.width, to.width),
    height: mix(from.height, to.height),
  }
}

/** A box grown by `by` on every side (the 6 px the ring is drawn outside the art, for instance). */
export function grown(box: Box, by: number): Box {
  return {
    x: box.x - by,
    y: box.y - by,
    width: box.width + by * 2,
    height: box.height + by * 2,
  }
}

/**
 * Where the ring slides: from where it is (the tile that lost focus, or the ring still on its way from
 * the move before) to the tile that has focus now. It only slides when both ends are wholly in view:
 * a ring that starts or ends out of sight would fly in from or out to somewhere else on the screen. The
 * ends are the rings' outer edges, so a ring that would be cut by the edge of its scroller does not slide.
 */
export function slides(
  start: Box,
  end: Box,
  visible: { start: Box; end: Box },
  thickness = 6,
): boolean {
  return (
    isWithin(grown(start, thickness), visible.start) &&
    isWithin(grown(end, thickness), visible.end)
  )
}
