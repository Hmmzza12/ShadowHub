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
type Pack = typeof import('./pack-3')

async function fresh(): Promise<{ motion: Motion; pack: Pack }> {
  vi.resetModules()
  const motion = await import('./motion')
  const pack = await import('./pack-3')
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

const OFF = [
  ['reduced motion', { reduceMotion: true }],
  ['performance mode', { performanceMode: true }],
  ['a running game', { gameRunning: true }],
] as const

describe('motion pack 3 (D66, moments 25 to 36)', () => {
  beforeEach(() => {
    anime.targets = 0
    windowsPrefers(false)
    document.body.innerHTML = ''
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  describe.each(OFF)('with %s', (_name, conditions) => {
    it('shows the end state at once, starts the game at once and never starts an animation', async () => {
      const { motion, pack } = await fresh()
      motion.setMotionConditions(conditions)
      const a = div()
      const b = div()
      const launch = vi.fn()
      const done = vi.fn()
      const bump = vi.fn()
      const hours = div()
      const minutes = div()

      await pack.shakeIcon(a)
      await pack.shakeField(a)
      await pack.launchSplash({ title: 'Ashen Gate', art: a, cover: b }, launch)
      await pack.playSessionSummary({
        card: a,
        hours,
        minutes,
        backup: b,
        unlocked: [div()],
        totalMinutes: 72,
      })
      await pack.dropInto(div(), { x: 0, y: 0 }, b, bump)
      await pack.springBack(div(), { x: 0, y: 0 })
      await pack.confetti({ x: 5, y: 5 }, ['red', 'blue'])
      await pack.libraryReady({ wall: a, tiles: [b], title: null }, done)
      pack.parallax(a, { x: 0.2, y: 0.1 })
      pack.slideSettingsPage(a, 1)
      pack.openShadowMode({ art: a, tabs: b, title: null, tiles: [div()] })
      pack.rememberStack(a)
      pack.fanIntoGrid([b])
      await pack.fadeToBlack('Going to sleep…')
      pack.padGone([a], b)
      await pack.padBack([a], b)

      expect(launch).toHaveBeenCalledTimes(1)
      expect(done).toHaveBeenCalledTimes(1)
      expect(bump).toHaveBeenCalledTimes(1)
      // The session reads its real numbers at once: 72 minutes is 1 h 12 m.
      expect(hours.textContent).toBe('1')
      expect(minutes.textContent).toBe('12')
      expect(
        document.querySelector('.sh-splash, .sh-fade-black, .sh-confetti'),
      ).toBeNull()
      expect(a.style.transform).toBe('')
      expect(anime.targets).toBe(0)
    })
  })

  it('starts the game behind the splash, 620 ms in, and removes the splash again', async () => {
    const { motion, pack } = await fresh()
    motion.setMotionConditions({})
    vi.useFakeTimers()
    const launch = vi.fn()
    const play = pack.launchSplash(
      { title: 'Ashen Gate', art: null, cover: null },
      launch,
    )
    expect(document.querySelector('.sh-splash')).not.toBeNull()
    expect(launch).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(700)
    expect(launch).toHaveBeenCalledTimes(1)
    await play
    expect(document.querySelector('.sh-splash')).toBeNull()
  })

  it('counts the session time up to the real value and ends on it', async () => {
    const { motion, pack } = await fresh()
    motion.setMotionConditions({})
    const hours = div()
    const minutes = div()
    await pack.playSessionSummary({
      card: div(),
      hours,
      minutes,
      backup: null,
      unlocked: [],
      totalMinutes: 135,
    })
    await vi.waitFor(() => expect(minutes.textContent).toBe('15'))
    expect(hours.textContent).toBe('2')
  })

  it('takes the dim away again when the power command failed', async () => {
    const { motion, pack } = await fresh()
    motion.setMotionConditions({})
    await pack.fadeToBlack('Restarting…')
    expect(document.querySelector('.sh-fade-black')).not.toBeNull()
    pack.clearFade()
    expect(document.querySelector('.sh-fade-black')).toBeNull()
  })

  it('shakes a field and puts it back where it was', async () => {
    const { motion, pack } = await fresh()
    motion.setMotionConditions({})
    const field = div()
    await pack.shakeField(field)
    expect(anime.targets).toBeGreaterThanOrEqual(5)
    expect(field.style.transform).toBe('')
  })

  it('leaves no confetti behind once it has fallen', async () => {
    const { motion, pack } = await fresh()
    motion.setMotionConditions({})
    await pack.confetti({ x: 10, y: 10 }, ['red', 'blue', 'green'])
    expect(document.querySelectorAll('.sh-confetti')).toHaveLength(0)
    expect(anime.targets).toBeGreaterThan(40)
  })
})
