import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Box } from './ring-geometry'

/**
 * D74: the ring that slides between Shadow Mode's tiles. Anime.js is replaced by a clock the test turns, so
 * the ring can be looked at part of the way along, and the tiles move (a scroll) while it is in the air.
 */
const anime = vi.hoisted(() => ({
  runs: [] as {
    target: { value: number }
    params: Record<string, unknown>
    finish: () => void
  }[],
}))

vi.mock('animejs', () => ({
  animate: (
    target: { value: number },
    params: Record<string, unknown> & {
      value: number
      onUpdate?: () => void
      onComplete?: () => void
    },
  ) => {
    const run = {
      target,
      params,
      finish: () => {
        target.value = params.value
        params.onUpdate?.()
        params.onComplete?.()
      },
    }
    anime.runs.push(run)
    return { complete: () => run.finish() }
  },
}))

type Pack = typeof import('./pack-1')

async function fresh(): Promise<Pack> {
  vi.resetModules()
  const motion = await import('./motion')
  motion.setMotionConditions({ ignoreSystem: true })
  return import('./pack-1')
}

/** Where every element is on the screen (jsdom has no layout). */
const place = new Map<Element, Box>()

/**
 * Where an element is on the screen: where the test put it, or, for the sliding ring (which the page places
 * with styles), what its styles say, as a browser would work it out.
 */
function boxOf(element: Element): Box {
  const given = place.get(element)
  if (given) return given
  const ghost = element as HTMLElement
  if (!ghost.classList?.contains('sh-glide-ring'))
    return { x: 0, y: 0, width: 0, height: 0 }
  const canvas = ghost.closest('.tv-canvas')
  const frame = (canvas && place.get(canvas)) || {
    x: 0,
    y: 0,
    width: 1280,
    height: 720,
  }
  const scale = frame.width / 1280
  const [, x = '0', y = '0'] =
    /translate\(([-\d.e]+)px, ([-\d.e]+)px\)/.exec(ghost.style.transform) ?? []
  return {
    x: frame.x + Number(x) * scale,
    y: frame.y + Number(y) * scale,
    width: Number.parseFloat(ghost.style.width) * scale,
    height: Number.parseFloat(ghost.style.height) * scale,
  }
}

beforeEach(() => {
  anime.runs.length = 0
  place.clear()
  document.body.innerHTML = ''
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }))
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(
    function (this: Element) {
      const box = boxOf(this)
      return {
        x: box.x,
        y: box.y,
        left: box.x,
        top: box.y,
        right: box.x + box.width,
        bottom: box.y + box.height,
        width: box.width,
        height: box.height,
        toJSON: () => box,
      } as DOMRect
    },
  )
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const ART = 'tv-cover__art'

/** A Shadow Mode canvas (1280 wide, drawn at `scale`) with a scroller in it and tiles in the scroller. */
function stage(scale = 1) {
  const canvas = document.createElement('div')
  canvas.className = 'tv-canvas'
  Object.defineProperty(canvas, 'offsetWidth', { value: 1280 })
  place.set(canvas, { x: 0, y: 0, width: 1280 * scale, height: 720 * scale })
  const scroller = document.createElement('div')
  scroller.style.overflow = 'hidden'
  // 150 px down the canvas, 490 px high.
  place.set(scroller, {
    x: 0,
    y: 150 * scale,
    width: 1280 * scale,
    height: 490 * scale,
  })
  canvas.appendChild(scroller)
  document.body.appendChild(canvas)
  const tile = (x: number, y: number) => {
    const button = document.createElement('button')
    button.className = 'tv-cover'
    const art = document.createElement('span')
    art.className = ART
    button.appendChild(art)
    scroller.appendChild(button)
    place.set(art, {
      x: x * scale,
      y: y * scale,
      width: 180 * scale,
      height: 270 * scale,
    })
    return { button, art }
  }
  return { canvas, scroller, tile }
}

const near = (actual: Box, expected: Box) => {
  expect(actual.x).toBeCloseTo(expected.x, 3)
  expect(actual.y).toBeCloseTo(expected.y, 3)
  expect(actual.width).toBeCloseTo(expected.width, 3)
  expect(actual.height).toBeCloseTo(expected.height, 3)
}

/** The ring a 180 x 270 art at (x, y) has: 6 % bigger about its centre. */
const ring = (x: number, y: number, scale = 1): Box => ({
  x: (x - 5.4) * scale,
  y: (y - 8.1) * scale,
  width: 180 * 1.06 * scale,
  height: 270 * 1.06 * scale,
})

/** The animation has started once the lazy import of Anime.js has been awaited. */
const started = () =>
  vi.waitFor(() => expect(anime.runs.length).toBeGreaterThan(0))
const step = (run: number, progress: number) => {
  anime.runs[run]!.target.value = progress
  ;(anime.runs[run]!.params.onUpdate as () => void)()
}
const ghosts = () => document.querySelectorAll<HTMLElement>('.sh-glide-ring')

describe('the ring that slides between tiles (D74)', () => {
  it('slides from the old tile’s ring to the new tile’s and lands exactly on it; the tile’s own ring waits until then', async () => {
    const pack = await fresh()
    const { tile } = stage()
    const a = tile(100, 170)
    const b = tile(320, 170)
    const glide = pack.glideRing(a.button, b.button)
    expect(b.button.dataset.gliding).toBe('on')
    expect(ghosts()).toHaveLength(1)
    // It is where the old ring was before anything moves, so there is no frame on the new tile first.
    near(boxOf(ghosts()[0]!), ring(100, 170))
    await started()
    step(0, 0.5)
    near(boxOf(ghosts()[0]!), {
      x: (ring(100, 170).x + ring(320, 170).x) / 2,
      y: ring(100, 170).y,
      width: 180 * 1.06,
      height: 270 * 1.06,
    })
    anime.runs[0]!.finish()
    await glide
    expect(ghosts()).toHaveLength(0)
    expect(b.button.dataset.gliding).toBeUndefined()
  })

  it('goes with the tiles when the grid scrolls in the middle of the slide, and lands on the tile, not where it was', async () => {
    const pack = await fresh()
    const { tile } = stage()
    const a = tile(100, 170)
    const b = tile(320, 170)
    const glide = pack.glideRing(a.button, b.button)
    await started()
    step(0, 0.5)
    // The grid scrolls 90 px up: both tiles are 90 px higher now.
    place.set(a.art, { x: 100, y: 80, width: 180, height: 270 })
    place.set(b.art, { x: 320, y: 80, width: 180, height: 270 })
    step(0, 1)
    near(boxOf(ghosts()[0]!), ring(320, 80))
    anime.runs[0]!.finish()
    await glide
    expect(ghosts()).toHaveLength(0)
  })

  it('does not slide when the new tile is not wholly in view (a move that scrolls): the tile’s own ring shows, and moves with it', async () => {
    const pack = await fresh()
    const { tile } = stage()
    const a = tile(100, 400)
    // 100 px below the bottom of the scroller (which ends 640 px down).
    const b = tile(100, 740)
    await pack.glideRing(a.button, b.button)
    expect(ghosts()).toHaveLength(0)
    expect(b.button.dataset.gliding).toBeUndefined()
    expect(anime.runs).toHaveLength(0)
  })

  it('does not slide from a tile that has been scrolled out of view, so no ring flies in from the top bar', async () => {
    const pack = await fresh()
    const { tile } = stage()
    const a = tile(100, -150)
    const b = tile(100, 170)
    await pack.glideRing(a.button, b.button)
    expect(ghosts()).toHaveLength(0)
    expect(b.button.dataset.gliding).toBeUndefined()
  })

  it('lets a new move end the slide that is still going: one ring, starting where the last one is, ending on the newest tile', async () => {
    const pack = await fresh()
    const { tile } = stage()
    const a = tile(100, 170)
    const b = tile(320, 170)
    const c = tile(540, 170)
    const first = pack.glideRing(a.button, b.button)
    await started()
    step(0, 0.5)
    const midway = boxOf(ghosts()[0]!)
    // Another press before the first slide has finished.
    const second = pack.glideRing(b.button, c.button)
    // Only one ring, the new tile's own hidden, the one before it shown again.
    expect(ghosts()).toHaveLength(1)
    expect(b.button.dataset.gliding).toBeUndefined()
    expect(c.button.dataset.gliding).toBe('on')
    // It starts from where the old ring was, not from tile b: no jump back.
    near(boxOf(ghosts()[0]!), midway)
    await vi.waitFor(() => expect(anime.runs.length).toBe(2))
    anime.runs[0]!.finish()
    await first
    // The old slide ending late does not touch the new one.
    expect(ghosts()).toHaveLength(1)
    expect(c.button.dataset.gliding).toBe('on')
    step(1, 1)
    near(boxOf(ghosts()[0]!), ring(540, 170))
    anime.runs[1]!.finish()
    await second
    expect(ghosts()).toHaveLength(0)
    expect(c.button.dataset.gliding).toBeUndefined()
  })

  it('ends when focus leaves the tiles: the copy goes and nothing is left hidden', async () => {
    const pack = await fresh()
    const { tile } = stage()
    const a = tile(100, 170)
    const b = tile(320, 170)
    const glide = pack.glideRing(a.button, b.button)
    await started()
    pack.cancelGlideRing()
    expect(ghosts()).toHaveLength(0)
    expect(b.button.dataset.gliding).toBeUndefined()
    // Cancelling with nothing sliding is harmless.
    pack.cancelGlideRing()
    anime.runs[0]!.finish()
    await glide
    expect(ghosts()).toHaveLength(0)
  })

  it('drops the copy when the tile it is heading for is gone (a row that was taken away)', async () => {
    const pack = await fresh()
    const { tile } = stage()
    const a = tile(100, 170)
    const b = tile(320, 170)
    const glide = pack.glideRing(a.button, b.button)
    await started()
    b.button.remove()
    step(0, 0.5)
    expect(ghosts()).toHaveLength(0)
    anime.runs[0]!.finish()
    await glide
  })

  it('is drawn in the canvas, so a canvas scaled to the screen scales the ring with it', async () => {
    const pack = await fresh()
    const { canvas, tile } = stage(1.5)
    const a = tile(100, 170)
    const b = tile(320, 170)
    const glide = pack.glideRing(a.button, b.button)
    const ghost = ghosts()[0]!
    // In the canvas, in canvas pixels: 1.5 times smaller than the screen box.
    expect(ghost.parentElement).toBe(canvas)
    expect(ghost.style.position).toBe('absolute')
    near(boxOf(ghost), ring(100, 170, 1.5))
    expect(Number.parseFloat(ghost.style.width)).toBeCloseTo(180 * 1.06, 3)
    await started()
    step(0, 1)
    near(boxOf(ghosts()[0]!), ring(320, 170, 1.5))
    anime.runs[0]!.finish()
    await glide
  })

  it('makes no copy at all when motion is off', async () => {
    vi.resetModules()
    const motion = await import('./motion')
    motion.setMotionConditions({ ignoreSystem: true, reduceMotion: true })
    const pack = await import('./pack-1')
    const { tile } = stage()
    const a = tile(100, 170)
    const b = tile(320, 170)
    await pack.glideRing(a.button, b.button)
    expect(ghosts()).toHaveLength(0)
    expect(b.button.dataset.gliding).toBeUndefined()
  })
})
