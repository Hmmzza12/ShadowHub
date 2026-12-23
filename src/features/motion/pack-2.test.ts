import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const anime = vi.hoisted(() => ({ targets: 0 }))

vi.mock('animejs', () => ({
  animate: (
    target: Record<string, unknown>,
    params: Record<string, unknown>,
  ) => {
    anime.targets += 1
    if ('value' in params && target && typeof target === 'object')
      target.value = params.value
    ;(params.onUpdate as (() => void) | undefined)?.()
    const onComplete = params.onComplete as () => void
    const animation = { complete: () => animation }
    queueMicrotask(onComplete)
    return animation
  },
}))

type Motion = typeof import('./motion')
type Pack = typeof import('./pack-2')

async function fresh(): Promise<{ motion: Motion; pack: Pack }> {
  vi.resetModules()
  const motion = await import('./motion')
  const pack = await import('./pack-2')
  return { motion, pack }
}

function windowsPrefers(reduced: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: reduced && query === '(prefers-reduced-motion: reduce)',
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }))
}

const div = () => document.body.appendChild(document.createElement('div'))
const svg = () =>
  document.body.appendChild(
    document.createElementNS('http://www.w3.org/2000/svg', 'path'),
  )

const OFF = [
  ['reduced motion', { reduceMotion: true }],
  ['performance mode', { performanceMode: true }],
  ['a running game', { gameRunning: true }],
] as const

describe('motion pack 2 (D66, moments 14 to 24)', () => {
  beforeEach(() => {
    anime.targets = 0
    windowsPrefers(false)
    document.body.innerHTML = ''
  })
  afterEach(() => vi.unstubAllGlobals())

  describe.each(OFF)('with %s', (_name, conditions) => {
    it('shows the end state at once and never starts an animation', async () => {
      const { motion, pack } = await fresh()
      motion.setMotionConditions(conditions)
      const a = div()
      const b = div()
      const c = svg()
      const box = div()
      pack.rememberCover('g', a)

      // Performance mode keeps the plain fade of the page (not the flight): it is checked on its own below.
      if (!('performanceMode' in conditions)) await pack.flyCoverIn('g', b)
      await pack.flyCoverHome('g', b)
      pack.fillHoldRing(c, 650)
      await pack.releaseHoldRing(c)
      pack.openPowerMenu(a, [b])
      pack.staggerResults([a, b])
      const badge = div()
      badge.textContent = '−75%'
      await pack.countDiscount(badge, 75)
      pack.drawEmptyIcon([c as unknown as SVGGeometryElement], [a])
      pack.popHints([a, b])
      await pack.foldAway(a, box, { x: 0, y: 0, width: 10, height: 10 })
      await pack.fanCovers([a], b)
      pack.scanFinished({ arrow: c, check: svg(), added: b })

      // The sale badge ends on the real number and nothing was left behind or moved.
      expect(badge.textContent).toBe('−75%')
      expect(
        document.body.querySelectorAll('[aria-hidden="true"]'),
      ).toHaveLength(0)
      expect(a.style.transform).toBe('')
      expect(b.style.opacity).toBe('1')
      expect(anime.targets).toBe(0)
    })
  })

  it('opens a game page with the plain fade, and no flying copy, in performance mode', async () => {
    const { motion, pack } = await fresh()
    motion.setMotionConditions({ performanceMode: true })
    const cover = div()
    const page = div()
    pack.rememberCover('g', cover)
    await pack.flyCoverIn('g', page)
    // One fade of the page; no canvas copy of the cover was ever put on the screen.
    expect(anime.targets).toBe(1)
    expect(document.body.querySelector('[data-cover-ghost]')).toBeNull()
  })

  it('leaves only a picture of a tile that folds away: no focus, not taken for the game', async () => {
    const { pack } = await fresh()
    const box = div()
    const tile = document.createElement('button')
    tile.dataset.gameId = 'g'
    const done = pack.foldAway(tile, box, { x: 0, y: 0, width: 10, height: 10 })
    expect(box.contains(tile)).toBe(true)
    expect(box.querySelector('[data-game-id]')).toBeNull()
    expect(tile.hasAttribute('inert')).toBe(true)
    await done
    expect(box.contains(tile)).toBe(false)
  })

  it('counts a discount up to the real value', async () => {
    const { motion, pack } = await fresh()
    motion.setMotionConditions({})
    const badge = div()
    badge.textContent = '−40%'
    await pack.countDiscount(badge, 40, { index: 1 })
    expect(anime.targets).toBe(1)
    expect(badge.textContent).toBe('−40%')
  })

  it('puts a cover only into the page it was pressed for, and only just after', async () => {
    const { motion, pack } = await fresh()
    motion.setMotionConditions({})
    const cover = div()
    pack.rememberCover('one', cover)
    const page = div()
    await pack.flyCoverIn('other', page)
    expect(anime.targets).toBe(0)
    await pack.flyCoverIn('one', page)
    expect(anime.targets).toBeGreaterThan(0)
    // The flying copy is gone again when it has landed.
    expect(document.querySelectorAll('[aria-hidden="true"]')).toHaveLength(0)
  })

  it('draws a line and fades the words up when an empty state appears', async () => {
    const { motion, pack } = await fresh()
    motion.setMotionConditions({})
    const line = svg() as unknown as SVGGeometryElement
    line.getTotalLength = () => 40
    const words = div()
    pack.drawEmptyIcon([line], [words])
    expect(line.style.strokeDasharray).toBe('40')
    expect(words.style.opacity).toBe('0')
    await vi.waitFor(() => expect(anime.targets).toBeGreaterThan(1))
  })
})
