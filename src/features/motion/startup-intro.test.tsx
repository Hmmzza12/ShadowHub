import { act, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { StartupIntro } from './startup-intro'
import { setMotionConditions } from './motion'
import { rememberStartup, resetStartup, startupWanted } from './startup-store'

const anime = vi.hoisted(() => ({ targets: 0, hold: false }))

vi.mock('animejs', () => ({
  animate: (
    _target: unknown,
    params: Record<string, unknown> & { onComplete: () => void },
  ) => {
    anime.targets += 1
    const animation = { complete: () => animation }
    // The logo's own layer fade is the last step; the others finish at once.
    if (!anime.hold) queueMicrotask(params.onComplete)
    return animation
  },
}))

function windowsPrefers(reduced: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: reduced && query === '(prefers-reduced-motion: reduce)',
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }))
}

const gate = {
  on: true,
  performance: false,
  reduceMotion: false,
  ignoreSystem: false,
}

describe('the start-up logo (D66, part 4)', () => {
  beforeEach(() => {
    anime.targets = 0
    anime.hold = false
    window.localStorage.clear()
    window.location.hash = ''
    resetStartup()
    setMotionConditions({
      reduceMotion: false,
      performanceMode: false,
      gameRunning: false,
      ignoreSystem: false,
    })
    windowsPrefers(false)
  })
  afterEach(() => vi.unstubAllGlobals())

  it('is on by default: the logo plays once and goes, and the page under it is never blocked', async () => {
    anime.hold = true
    const { container } = render(<StartupIntro />)
    const layer = container.querySelector('.sh-startup')
    expect(layer).not.toBeNull()
    // It is decoration: hidden from assistive technology.
    expect(layer).toHaveAttribute('aria-hidden', 'true')
    await vi.waitFor(() => expect(anime.targets).toBeGreaterThan(0))
    anime.hold = false
  })

  it('is absent when it is turned off, with reduced motion or in performance mode', () => {
    for (const patch of [
      { on: false },
      { reduceMotion: true },
      { performance: true },
    ]) {
      resetStartup()
      rememberStartup({ ...gate, ...patch })
      expect(startupWanted()).toBe(false)
      const { container, unmount } = render(<StartupIntro />)
      expect(container.querySelector('.sh-startup')).toBeNull()
      unmount()
    }
    expect(anime.targets).toBe(0)
  })

  it('follows Windows asking for less motion, unless Reduce motion is Off', () => {
    windowsPrefers(true)
    rememberStartup(gate)
    expect(startupWanted()).toBe(false)
    rememberStartup({ ...gate, ignoreSystem: true })
    expect(startupWanted()).toBe(true)
  })

  it('plays on a first start even when Windows has its animations off, because Off is the default (D70)', () => {
    windowsPrefers(true)
    // Nothing is stored yet: the first start of a new install.
    expect(startupWanted()).toBe(true)
    rememberStartup({ ...gate, ignoreSystem: true })
    expect(startupWanted()).toBe(true)
  })

  it('does not play over the welcome, which has its own first-launch logo', () => {
    window.location.hash = '#/welcome'
    const { container } = render(<StartupIntro />)
    expect(container.querySelector('.sh-startup')).toBeNull()
  })

  it('gives way to the welcome when the route becomes /welcome a moment after the first paint', () => {
    anime.hold = true
    const { container, rerender } = render(<StartupIntro />)
    expect(container.querySelector('.sh-startup')).not.toBeNull()
    // On a fresh install the hash is empty at first and only then navigates to the welcome.
    rerender(<StartupIntro welcome />)
    expect(container.querySelector('.sh-startup')).toBeNull()
    anime.hold = false
  })

  it('is removed when it has played', async () => {
    const { container } = render(<StartupIntro />)
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    expect(container.querySelector('.sh-startup')).toBeNull()
  })
})
