import { describe, expect, it } from 'vitest'
import {
  atRest,
  between,
  fromContent,
  FOCUS_SCALE,
  grown,
  intersect,
  isWithin,
  ringBox,
  slides,
  toContent,
  type Box,
  type Scroller,
} from './ring-geometry'

const near = (actual: Box, expected: Box) => {
  expect(actual.x).toBeCloseTo(expected.x, 6)
  expect(actual.y).toBeCloseTo(expected.y, 6)
  expect(actual.width).toBeCloseTo(expected.width, 6)
  expect(actual.height).toBeCloseTo(expected.height, 6)
}

/** A Shadow Mode library: the scroller's visible area, 150 px down the 1280 x 720 canvas. */
const scroller = (scrollTop: number): Scroller => ({
  view: { x: 0, y: 150, width: 1280, height: 490 },
  scrollLeft: 0,
  scrollTop,
})

describe('the focus ring’s position math (D74)', () => {
  it('is the tile’s art grown by the focus scale about its centre: the tile’s box plus the ring offset', () => {
    const art = { x: 100, y: 200, width: 200, height: 300 }
    // 6 % of the size, half on each side: 6 px left and right, 9 px above and below.
    near(ringBox(art), { x: 94, y: 191, width: 212, height: 318 })
    expect(FOCUS_SCALE).toBe(1.06)
    // The centre is where the art's centre is.
    const ring = ringBox(art)
    expect(ring.x + ring.width / 2).toBeCloseTo(200, 6)
    expect(ring.y + ring.height / 2).toBeCloseTo(350, 6)
  })

  it('does not depend on how far the focus spring has got: a tile drawn at 1.09 or 1.0 has the same ring', () => {
    const rest = { x: 100, y: 200, width: 200, height: 300 }
    const drawnAt = (scale: number): Box => ({
      x: rest.x - (rest.width * (scale - 1)) / 2,
      y: rest.y - (rest.height * (scale - 1)) / 2,
      width: rest.width * scale,
      height: rest.height * scale,
    })
    for (const scale of [1, 1.03, 1.06, 1.09]) {
      near(atRest(drawnAt(scale), scale), rest)
      near(ringBox(atRest(drawnAt(scale), scale)), ringBox(rest))
    }
  })

  it('is the tile’s box plus the offset after a scroll too: a box in the content comes back to where the tile is now', () => {
    // A tile in the third row of the content, 700 px down: below the visible area (490 px) until the grid scrolls.
    const tileInContent = { x: 240, y: 700, width: 180, height: 270 }
    const before = scroller(0)
    const after = scroller(400)
    const onScreenBefore = fromContent(tileInContent, before)
    const onScreenAfter = fromContent(tileInContent, after)
    expect(onScreenBefore.y).toBe(850)
    expect(onScreenAfter.y).toBe(450)
    // The tile moved up by the scroll, and so did its ring: ring = tile now + the same offset.
    near(ringBox(onScreenAfter), {
      x: tileInContent.x - 5.4,
      y: 450 - 8.1,
      width: 180 * 1.06,
      height: 270 * 1.06,
    })
    // A screen box and its place in the content are the same thing seen at two scroll positions.
    near(toContent(onScreenBefore, before), tileInContent)
    near(toContent(onScreenAfter, after), tileInContent)
    near(toContent(fromContent(tileInContent, after), after), tileInContent)
    // Sideways, a row that scrolls does the same.
    const row: Scroller = { ...before, scrollLeft: 300 }
    expect(fromContent({ x: 800, y: 0, width: 10, height: 10 }, row).x).toBe(
      500,
    )
  })

  it('slides only between two tiles that are both wholly in view, the ring’s own edge included', () => {
    const view = scroller(0).view
    const visible = { start: view, end: view }
    const tile = (y: number): Box =>
      ringBox({ x: 300, y, width: 180, height: 270 })
    // Both in view: slides.
    expect(slides(tile(170), tile(180), visible)).toBe(true)
    // The new tile is below the visible area (the move would scroll): the ring does not fly down to it.
    expect(slides(tile(170), tile(700), visible)).toBe(false)
    // The old tile has been scrolled out above: the ring does not fly in from the title or the saves pill.
    expect(slides(tile(-100), tile(170), visible)).toBe(false)
    // Wholly in view but the 6 px of ring would be cut by the scroller's edge: not either.
    const edge = view.y + view.height - 270 * FOCUS_SCALE
    expect(slides(tile(170), { ...tile(170), y: edge }, visible)).toBe(false)
    expect(slides(tile(170), { ...tile(170), y: edge - 8 }, visible)).toBe(true)
  })

  it('has a box part of the way, past the end for an overshoot, and a share of two boxes', () => {
    const a = { x: 0, y: 0, width: 100, height: 100 }
    const b = { x: 200, y: 100, width: 300, height: 200 }
    expect(between(a, b, 0)).toEqual(a)
    expect(between(a, b, 1)).toEqual(b)
    expect(between(a, b, 0.5)).toEqual({
      x: 100,
      y: 50,
      width: 200,
      height: 150,
    })
    expect(between(a, b, 1.1).x).toBeGreaterThan(b.x)
    expect(intersect(a, b)).toEqual({ x: 200, y: 100, width: 0, height: 0 })
    expect(intersect(a, { x: 50, y: 50, width: 100, height: 100 })).toEqual({
      x: 50,
      y: 50,
      width: 50,
      height: 50,
    })
    expect(grown(a, 6)).toEqual({ x: -6, y: -6, width: 112, height: 112 })
    expect(isWithin(a, { x: 0, y: 0, width: 100, height: 100 })).toBe(true)
    expect(isWithin(a, { x: 10, y: 0, width: 100, height: 100 })).toBe(false)
  })
})
