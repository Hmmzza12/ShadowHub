import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const anime = vi.hoisted(() => ({ loads: 0, targets: 0 }))

vi.mock('animejs', () => {
  anime.loads += 1
  return {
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
  }
})

type Motion = typeof import('./motion')
type Pack = typeof import('./pack-1')

async function fresh(): Promise<{ motion: Motion; pack: Pack }> {
  vi.resetModules()
  const motion = await import('./motion')
  const pack = await import('./pack-1')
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

/** The three conditions of D66 that turn every moment into its final state, Anime.js never loaded. */
const OFF = [
  ['reduced motion', { reduceMotion: true }],
  ['performance mode', { performanceMode: true }],
  ['a running game', { gameRunning: true }],
] as const

describe('motion pack 1 (D66, moments 1 to 13)', () => {
  beforeEach(() => {
    anime.loads = 0
    anime.targets = 0
    windowsPrefers(false)
    document.body.innerHTML = ''
  })
  afterEach(() => vi.unstubAllGlobals())

  describe.each(OFF)('with %s', (_name, conditions) => {
    it('applies every moment at once and never loads Anime.js', async () => {
      const { motion, pack } = await fresh()
      motion.setMotionConditions(conditions)
      const changed = vi.fn()
      const landed = vi.fn()
      const counter = vi.fn()
      const wrote = vi.fn()
      const bumped = vi.fn()
      const running = vi.fn()
      const a = div()
      const b = div()
      const c = div()

      await pack.revealTheme({ x: 10, y: 10 }, changed)
      await pack.glideRing(a, b)
      pack.reflowTiles(c, {
        tiles: new Map([['x', { x: 0, y: 0, width: 1, height: 1 }]]),
        elements: new Map(),
        scrollTop: 0,
        scrollLeft: 0,
      })
      await pack.playLaunch({ button: a, fill: b, cover: c, running })
      await pack.flyHeart(a, b, landed)
      pack.revealFound([a, b], counter)
      await pack.countUp(42, wrote)
      await pack.backupDone({ level: a, check: null, copies: b, bump: bumped })
      pack.slideTab(a, b, 1)
      await pack.glidePill(
        c,
        { x: 0, y: 0, width: 1, height: 1 },
        { x: 5, y: 0, width: 2, height: 1 },
        a,
      )
      pack.driftArt(a, b)
      pack.swipeStory(a, b, 1)
      pack.tiltCover(a, { x: 1, y: 1 })
      pack.untiltCover(a)
      pack.cascadeSheet({ dim: a, sheet: b, items: [c] })

      expect(changed).toHaveBeenCalledTimes(1)
      expect(landed).toHaveBeenCalledTimes(1)
      expect(running).toHaveBeenCalledTimes(1)
      expect(counter).toHaveBeenLastCalledWith(2)
      expect(wrote).toHaveBeenLastCalledWith(42)
      expect(bumped).toHaveBeenCalledTimes(1)
      // Nothing was left in the page and nothing was moved.
      expect(document.querySelector('.sh-glide-ring, .sh-tab-ghost')).toBeNull()
      expect(a.style.transform).toBe('')
      expect(b.style.opacity).toBe('')
      expect(anime.targets).toBe(0)
    })
  })

  it('opens the new theme as a circle from the card when motion is on, and clears its variables after', async () => {
    const { motion, pack } = await fresh()
    motion.setMotionConditions({})
    const finished = Promise.resolve()
    let update: (() => void) | undefined
    ;(document as unknown as Record<string, unknown>).startViewTransition = (
      callback: () => void,
    ) => {
      update = callback
      callback()
      return { ready: Promise.resolve(), finished }
    }
    const changed = vi.fn()
    await pack.revealTheme({ x: 20, y: 30 }, changed)
    expect(update).toBeDefined()
    expect(changed).toHaveBeenCalledTimes(1)
    expect(anime.targets).toBe(1)
    const root = document.documentElement
    expect(root.dataset.reveal).toBeUndefined()
    expect(root.style.getPropertyValue('--sh-reveal-r')).toBe('')
    delete (document as unknown as Record<string, unknown>).startViewTransition
  })

  it('changes the theme at once when the browser has no view transitions', async () => {
    const { motion, pack } = await fresh()
    motion.setMotionConditions({})
    const changed = vi.fn()
    await pack.revealTheme({ x: 1, y: 1 }, changed)
    expect(changed).toHaveBeenCalledTimes(1)
    expect(anime.targets).toBe(0)
  })

  it('shows one ring while it glides: the new tile’s own waits, then takes over', async () => {
    const { motion, pack } = await fresh()
    motion.setMotionConditions({})
    const from = div()
    const to = div()
    // Both tiles are in view (there is no layout here, so say where they are). Where the ring goes in
    // between, and when it does not slide at all, is ring-glide.test.ts.
    for (const [tile, x] of [
      [from, 100],
      [to, 300],
    ] as const)
      vi.spyOn(tile, 'getBoundingClientRect').mockReturnValue({
        x,
        y: 100,
        left: x,
        top: 100,
        right: x + 120,
        bottom: 280,
        width: 120,
        height: 180,
        toJSON: () => ({}),
      })
    const glide = pack.glideRing(from, to)
    expect(to.dataset.gliding).toBe('on')
    expect(document.querySelectorAll('.sh-glide-ring')).toHaveLength(1)
    await glide
    expect(to.dataset.gliding).toBeUndefined()
    expect(document.querySelectorAll('.sh-glide-ring')).toHaveLength(0)
  })

  it('glides a highlight under the words and hands over to the real one', async () => {
    const { motion, pack } = await fresh()
    motion.setMotionConditions({})
    const nav = div()
    const real = nav.appendChild(document.createElement('button'))
    const glide = pack.glidePill(
      nav,
      { x: 0, y: 0, width: 10, height: 4 },
      { x: 20, y: 0, width: 10, height: 4 },
      real,
    )
    expect(real.dataset.gliding).toBe('on')
    expect(nav.querySelector<HTMLElement>('.sh-tab-ghost')?.style.zIndex).toBe(
      '0',
    )
    await glide
    expect(real.dataset.gliding).toBeUndefined()
    expect(nav.querySelector('.sh-tab-ghost')).toBeNull()
  })

  it('counts up to the real value and ends on it', async () => {
    const { motion, pack } = await fresh()
    motion.setMotionConditions({})
    const wrote = vi.fn()
    await pack.countUp(312, wrote)
    expect(anime.targets).toBe(1)
    expect(wrote).toHaveBeenCalledWith(0)
    expect(wrote).toHaveBeenLastCalledWith(312)
  })

  it('a theme card remembers where it was pressed, once', async () => {
    const { pack } = await fresh()
    const card = div()
    pack.rememberThemeOrigin({ clientX: 40, clientY: 60, currentTarget: card })
    expect(pack.takeThemeOrigin()).toEqual({ x: 40, y: 60 })
    expect(pack.takeThemeOrigin()).toBeNull()
    const replace = vi.fn()
    pack.replaceWithReveal(replace, 'next')
    expect(replace).toHaveBeenCalledWith('next')
  })

  it('moves the tiles that stay and fades in the ones that arrive', async () => {
    const { motion, pack } = await fresh()
    motion.setMotionConditions({})
    const box = div()
    const stay = document.createElement('div')
    stay.dataset.flip = 'stay'
    const fresher = document.createElement('div')
    fresher.dataset.flip = 'new'
    box.append(stay, fresher)
    pack.reflowTiles(box, {
      tiles: new Map([['stay', { x: 100, y: 0, width: 10, height: 10 }]]),
      elements: new Map(),
      scrollTop: 0,
      scrollLeft: 0,
    })
    // The tile that stays starts where it was (100 px away) and the new one starts hidden.
    expect(stay.style.transform).toContain('translateX(100px)')
    expect(fresher.style.opacity).toBe('0')
    await vi.waitFor(() => expect(anime.targets).toBeGreaterThan(0))
  })

  describe('a big page of Shadow Mode is replaced (LT / RT)', () => {
    interface Played {
      element: Element
      frames: Keyframe[]
      options: KeyframeAnimationOptions
      cancelled: boolean
      end: () => void
    }
    let played: Played[] = []
    beforeEach(() => {
      played = []
      Element.prototype.animate = function (
        this: Element,
        frames: Keyframe[],
        options: KeyframeAnimationOptions,
      ) {
        let end = () => {}
        let drop = () => {}
        const finished = new Promise<void>((resolve, reject) => {
          end = resolve
          drop = () => reject(new Error('cancelled'))
        })
        finished.catch(() => undefined)
        const one = {
          element: this,
          frames,
          options,
          cancelled: false,
          end,
        }
        played.push(one)
        return {
          finished,
          finish: end,
          cancel: () => {
            one.cancelled = true
            drop()
          },
        }
      } as never
    })
    afterEach(() => {
      delete (Element.prototype as Partial<Element>).animate
    })
    const ghosts = () => document.querySelectorAll('[data-page-ghost]')
    function screen() {
      document.body.innerHTML =
        '<div><main class="tv-main"><button id="one" data-game-id="g-1">Old</button></main></div>'
      return document.querySelector<HTMLElement>('.tv-main')!
    }

    it('fades the old page out first; the new one waits for it, then slides in', async () => {
      const { motion, pack } = await fresh()
      motion.setMotionConditions({})
      const page = screen()
      pack.leavePage(page)
      expect(ghosts()).toHaveLength(1)
      expect(
        document.querySelectorAll('#one, [data-game-id="g-1"]'),
      ).toHaveLength(1)
      page.innerHTML = 'New'
      pack.slideTab(null, page, 1)
      const [out, into] = played
      expect(out!.element).toBe(ghosts()[0])
      expect(out!.options.duration).toBe(90)
      expect(out!.frames.at(-1)).toEqual({ opacity: 0 })
      // Not to be seen until the old one has gone.
      expect(into!.element).toBe(page)
      expect(into!.options).toMatchObject({
        delay: 90,
        duration: 200,
        fill: 'backwards',
      })
      expect(into!.frames[0]).toEqual({
        opacity: 0,
        transform: 'translateX(40px)',
      })
      out!.end()
      await Promise.resolve()
      await Promise.resolve()
      expect(ghosts()).toHaveLength(0)
    })

    it('a quick second press ends the first change and leaves one copy at most', async () => {
      const { motion, pack } = await fresh()
      motion.setMotionConditions({})
      const page = screen()
      pack.leavePage(page)
      pack.slideTab(null, page, 1)
      const first = played[1]!
      pack.leavePage(page)
      pack.slideTab(null, page, 1)
      expect(first.cancelled).toBe(true)
      expect(ghosts()).toHaveLength(1)
    })

    it.each(OFF)('changes at once with %s', async (_name, conditions) => {
      const { motion, pack } = await fresh()
      motion.setMotionConditions(conditions)
      const page = screen()
      pack.leavePage(page)
      pack.slideTab(null, page, 1)
      expect(ghosts()).toHaveLength(0)
      expect(played).toHaveLength(0)
    })
  })
})
