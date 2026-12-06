import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const anime = vi.hoisted(() => ({
  loads: 0,
  calls: [] as Array<{ target: unknown; params: Record<string, unknown> }>,
}))

vi.mock('animejs', () => {
  anime.loads += 1
  return {
    animate: (target: unknown, params: Record<string, unknown>) => {
      anime.calls.push({ target, params })
      const onComplete = params.onComplete as () => void
      const animation = { complete: () => animation }
      queueMicrotask(onComplete)
      return animation
    },
  }
})

type Motion = typeof import('./motion')
type Moments = typeof import('./moments')

async function fresh(): Promise<{ motion: Motion; moments: Moments }> {
  vi.resetModules()
  const motion = await import('./motion')
  const moments = await import('./moments')
  return { motion, moments }
}

function windowsPrefers(reduced: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: reduced && query === '(prefers-reduced-motion: reduce)',
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }))
}

describe('the moments of the motion pass (D54)', () => {
  beforeEach(() => {
    anime.loads = 0
    anime.calls = []
    windowsPrefers(false)
  })
  afterEach(() => vi.unstubAllGlobals())

  it('does nothing and never loads Anime.js when motion is off', async () => {
    const { motion, moments } = await fresh()
    motion.setMotionConditions({ reduceMotion: true })
    const el = document.createElement('div')
    el.style.opacity = '0.5'
    await moments.riseIn(el)
    await moments.scaleIn(el)
    await moments.pulse(el)
    await moments.popStar(el)
    moments.staggerFade([el, el])
    expect(el.style.opacity).toBe('0.5')
    expect(el.style.transform).toBe('')
    expect(anime.loads).toBe(0)
    // The focus spring still shows its steady state, at once.
    await moments.focusSpring(el)
    expect(el.style.transform).toBe('scale(1.06)')
    expect(anime.loads).toBe(0)
  })

  it('is just as quiet in performance mode and while a game runs', async () => {
    const { motion, moments } = await fresh()
    for (const off of [{ performanceMode: true }, { gameRunning: true }]) {
      motion.setMotionConditions({
        reduceMotion: false,
        performanceMode: false,
        gameRunning: false,
        ...off,
      })
      const el = document.createElement('div')
      await moments.riseIn(el)
      await moments.scaleIn(el)
      expect(el.style.opacity).toBe('')
    }
    expect(anime.loads).toBe(0)
  })

  it('lifts an element 8 px into place over 180 ms and leaves no transform behind', async () => {
    const { moments } = await fresh()
    const el = document.createElement('div')
    await moments.riseIn(el)
    expect(anime.calls).toHaveLength(1)
    expect(anime.calls[0]!.params).toMatchObject({
      opacity: 1,
      translateY: 0,
      duration: 180,
    })
    expect(el.style.opacity).toBe('1')
    expect(el.style.transform).toBe('')
  })

  it('slides a side panel in from the right over 220 ms, and is instant when motion is off', async () => {
    const { moments, motion } = await fresh()
    const el = document.createElement('div')
    await moments.slideInFromRight(el)
    expect(anime.calls).toHaveLength(1)
    expect(anime.calls[0]!.params).toMatchObject({
      opacity: 1,
      translateX: 0,
      duration: 220,
    })
    expect(el.style.transform).toBe('')
    anime.calls = []
    motion.setMotionConditions({ gameRunning: true })
    const still = document.createElement('div')
    await moments.slideInFromRight(still)
    expect(anime.calls).toHaveLength(0)
    expect(still.style.opacity).toBe('')
  })

  it('springs the TV focus 1.09 then 1.06 within 260 ms, and releases to nothing', async () => {
    const { moments } = await fresh()
    const el = document.createElement('div')
    await moments.focusSpring(el)
    expect(anime.calls.map((call) => call.params.scale)).toEqual([1.09, 1.06])
    const total = anime.calls.reduce(
      (sum, call) => sum + (call.params.duration as number),
      0,
    )
    expect(total).toBe(260)
    expect(el.style.transform).toBe('scale(1.06)')
    await moments.focusRelease(el)
    expect(el.style.transform).toBe('')
  })

  it('pops the star and flies six dots out, then removes them', async () => {
    const { moments } = await fresh()
    const parent = document.createElement('span')
    const star = document.createElement('span')
    parent.appendChild(star)
    await moments.popStar(star)
    expect(parent.querySelectorAll('.sh-burst-dot')).toHaveLength(0)
    expect(
      anime.calls.filter((call) => call.params.opacity === 0),
    ).toHaveLength(6)
    expect(
      anime.calls
        .filter((call) => call.target === star)
        .map((call) => call.params.scale),
    ).toEqual([1.3, 1])
  })

  it('fades staggered items 20 ms apart, capped at twelve steps', async () => {
    const { moments } = await fresh()
    const items = Array.from({ length: 20 }, () =>
      document.createElement('div'),
    )
    moments.staggerFade(items)
    await new Promise((resolve) => setTimeout(resolve, 20))
    const delays = anime.calls.map((call) => call.params.delay as number)
    expect(delays[0]).toBe(0)
    expect(delays[1]).toBe(20)
    expect(Math.max(...delays)).toBe(240)
  })
})
