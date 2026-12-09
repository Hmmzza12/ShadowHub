import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const anime = vi.hoisted(() => ({
  loads: 0,
  calls: [] as Array<{ target: unknown; params: Record<string, unknown> }>,
  complete: vi.fn(),
  /** When false, an animation runs until complete() is called. */
  finishOnItsOwn: true,
}))

/**
 * The stand-in for Anime.js. It is registered again for every fresh copy of the guard (below), so
 * `anime.loads` counts real loads whatever order the tests run in; a factory registered once would
 * run only for the first test that imported it.
 */
const mockAnime = () => {
  anime.loads += 1
  return {
    animate: (target: unknown, params: Record<string, unknown>) => {
      anime.calls.push({ target, params })
      const onComplete = params.onComplete as () => void
      const animation = {
        complete: () => {
          anime.complete()
          onComplete()
          return animation
        },
      }
      if (anime.finishOnItsOwn) queueMicrotask(onComplete)
      return animation
    },
  }
}

type Motion = typeof import('./motion')

async function freshMotion(): Promise<Motion> {
  vi.resetModules()
  vi.doMock('animejs', mockAnime)
  return import('./motion')
}

function prefersReducedMotion(matches: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: matches && query === '(prefers-reduced-motion: reduce)',
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }))
}

const final = { opacity: 1, scale: 1.06, translateY: 0 }
const finalTransform = 'translateY(0px) scale(1.06)'

describe('motion guard', () => {
  beforeEach(() => {
    anime.loads = 0
    anime.calls = []
    anime.complete.mockClear()
    anime.finishOnItsOwn = true
    prefersReducedMotion(false)
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it.each([
    ['the reduce-motion setting', { reduceMotion: true }],
    ['performance mode', { performanceMode: true }],
    ['a running game', { gameRunning: true }],
  ])(
    'applies the final state at once and never loads Anime.js with %s',
    async (_label, condition) => {
      const motion = await freshMotion()
      motion.setMotionConditions(condition)
      const element = document.createElement('div')

      const done = motion.animateTo(element, final)
      // Already final before the promise settles: no frame in between.
      expect(element.style.opacity).toBe('1')
      expect(element.style.transform).toBe(finalTransform)
      await done

      expect(anime.loads).toBe(0)
      expect(anime.calls).toHaveLength(0)
    },
  )

  it('follows the operating-system reduce-motion preference too, when Follow Windows is chosen', async () => {
    prefersReducedMotion(true)
    const motion = await freshMotion()
    motion.setMotionConditions({ ignoreSystem: false })
    const element = document.createElement('div')
    await motion.animateTo(element, final)
    expect(element.style.transform).toBe(finalTransform)
    expect(anime.loads).toBe(0)
  })

  it('loads Anime.js lazily, once, and animates when motion is allowed', async () => {
    const motion = await freshMotion()
    expect(anime.loads).toBe(0)
    const first = document.createElement('div')
    const second = document.createElement('div')

    await motion.animateTo(first, final, { duration: 120 })
    await motion.animateTo(second, { opacity: 0 })

    expect(anime.loads).toBe(1)
    expect(anime.calls).toHaveLength(2)
    expect(anime.calls[0]!.target).toBe(first)
    expect(anime.calls[0]!.params).toMatchObject({
      opacity: 1,
      scale: 1.06,
      translateY: 0,
      duration: 120,
    })
    expect(anime.calls[1]!.params).toMatchObject({ duration: 180 })
    expect(first.style.transform).toBe(finalTransform)
    expect(second.style.opacity).toBe('0')
  })

  it('jumps a running animation to its final state when a game starts', async () => {
    anime.finishOnItsOwn = false
    const motion = await freshMotion()
    const element = document.createElement('div')

    const done = motion.animateTo(element, final)
    await vi.waitFor(() => expect(anime.calls).toHaveLength(1))
    expect(element.style.transform).toBe('')

    motion.setMotionConditions({ gameRunning: true })
    await done
    expect(anime.complete).toHaveBeenCalledTimes(1)
    expect(element.style.opacity).toBe('1')
    expect(element.style.transform).toBe(finalTransform)
  })
})

describe('Reduce motion: Follow Windows, On, Off (Settings, 5.7)', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('plays every animation by default, even when Windows has its animations off (D70)', async () => {
    prefersReducedMotion(true)
    const motion = await freshMotion()
    motion.setMotionConditions({})
    expect(motion.getMotionConditions().ignoreSystem).toBe(true)
    expect(document.documentElement.dataset.motion).toBe('on')
    expect(motion.motionAllowed()).toBe(true)
  })

  it("follows Windows' preference through data-motion when Follow Windows is chosen, and not when Off is", async () => {
    prefersReducedMotion(true)
    const motion = await freshMotion()
    motion.setMotionConditions({ ignoreSystem: false })
    expect(document.documentElement.dataset.motion).toBe('off')
    expect(motion.motionAllowed()).toBe(false)

    motion.setMotionConditions({ ignoreSystem: true })
    expect(document.documentElement.dataset.motion).toBe('on')
    expect(motion.motionAllowed()).toBe(true)

    // "On" (the app's own reduce motion) and performance mode still win over "Off".
    motion.setMotionConditions({ reduceMotion: true })
    expect(document.documentElement.dataset.motion).toBe('off')
    motion.setMotionConditions({ reduceMotion: false, performanceMode: true })
    expect(document.documentElement.dataset.motion).toBe('off')
  })

  it('animates when Windows does not ask for less motion and nothing else is on', async () => {
    prefersReducedMotion(false)
    const motion = await freshMotion()
    motion.setMotionConditions({ ignoreSystem: false })
    expect(document.documentElement.dataset.motion).toBe('on')
  })
})
