import { render } from '@testing-library/react'
import { createElement, useRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The motion guard is replaced by one that records what each beat asks for and finishes at once.
const calls: {
  element: HTMLElement
  final: Record<string, number>
  options: Record<string, unknown>
}[] = []
const state = { allowed: true, gameRunning: false }
vi.mock('@/features/motion/motion', () => ({
  animateTo: vi.fn(
    async (
      element: HTMLElement,
      final: Record<string, number>,
      options: Record<string, unknown> = {},
    ) => {
      calls.push({ element, final, options })
    },
  ),
  getMotionConditions: () => ({
    reduceMotion: !state.allowed,
    performanceMode: false,
    gameRunning: state.gameRunning,
    ignoreSystem: false,
  }),
  motionAllowed: () => state.allowed && !state.gameRunning,
}))

let openGame: typeof import('./tv-open').openGame
let useOpenArrival: typeof import('./tv-open').useOpenArrival
let openLocked: typeof import('./tv-open').openLocked

function rect(x: number, y: number, w: number, h: number) {
  return {
    left: x,
    top: y,
    width: w,
    height: h,
    right: x + w,
    bottom: y + h,
    x,
    y,
    toJSON: () => ({}),
  } as DOMRect
}

function stage(count: number) {
  document.body.innerHTML = `
    <div class="tv-canvas">
      ${Array.from(
        { length: count },
        (_, index) => `
        <button class="tv-cover" data-game-id="g${index}">
          <span class="tv-cover__art"><img alt="" /></span>
          <span class="tv-cover__title">Game ${index}</span>
        </button>`,
      ).join('')}
    </div>`
  const canvas = document.querySelector<HTMLElement>('.tv-canvas')!
  canvas.getBoundingClientRect = () => rect(0, 0, 1280, 720)
  const cards = [...document.querySelectorAll<HTMLElement>('.tv-cover')]
  cards.forEach((card, index) => {
    const art = card.querySelector<HTMLElement>('.tv-cover__art')!
    art.getBoundingClientRect = () => rect(100 + index * 180, 200, 160, 240)
    card.querySelector<HTMLElement>('.tv-cover__title')!.getBoundingClientRect =
      () => rect(100 + index * 180, 450, 120, 20)
  })
  return cards
}

beforeEach(async () => {
  // A fresh module each time: the input lock is its own state.
  vi.resetModules()
  ;({ openGame, openLocked, useOpenArrival } = await import('./tv-open'))
  calls.length = 0
  state.allowed = true
  state.gameRunning = false
})
afterEach(() => {
  document.body.innerHTML = ''
})

describe('opening a game on TV (D57)', () => {
  it('dips the card, clears the others staggered outward from it, grows its art to the screen, then opens the page', async () => {
    const cards = stage(5)
    const go = vi.fn()
    openGame(cards[2]!, 'g2', go)
    // A picture of the art is in place of the card's: one layer on the body.
    const overlay = document.querySelector<HTMLElement>('.tv-open-overlay')!
    expect(overlay).not.toBeNull()
    expect(overlay.style.left).toBe('460px')
    expect(overlay.style.width).toBe('160px')
    // Input is held until the focus lands on Play.
    expect(openLocked()).toBe(true)
    await vi.waitFor(() => expect(go).toHaveBeenCalledTimes(1))

    const leaving = calls.filter(
      (call) => call.final.opacity === 0 && call.element !== overlay,
    )
    expect(leaving).toHaveLength(4)
    for (const call of leaving) {
      expect(call.final.translateY).toBe(28)
      expect(call.options.duration).toBe(220)
    }
    // Staggered 18 ms apart outward from the focused card (the card at index 2).
    const delayOf = (index: number) =>
      calls.find((call) => call.element === cards[index])!.options.delay
    expect(delayOf(2 - 1)).toBe(90 + 18)
    expect(delayOf(2 + 1)).toBe(90 + 18)
    expect(delayOf(0)).toBe(90 + 36)
    expect(delayOf(4)).toBe(90 + 36)

    // The dip, then (a portrait cover is never stretched into the wide hero) a small lift and a fade.
    const mine = calls.filter((call) => call.element === overlay)
    expect(mine[0]!.final).toEqual({ scale: 0.97 })
    expect(mine[0]!.options.duration).toBe(90)
    expect(mine).toHaveLength(2)
    expect(mine[1]!.final).toEqual({ translateY: -10, scale: 1.04, opacity: 0 })
    expect(mine[1]!.final.scale).toBeLessThan(1.1)
    expect(mine[1]!.options.duration).toBeLessThanOrEqual(400)
  })

  it('a landscape card still grows its art to the screen: one uniform scale, nothing stretched', async () => {
    const cards = stage(3)
    const art = cards[1]!.querySelector<HTMLElement>('.tv-cover__art')!
    art.getBoundingClientRect = () => rect(300, 200, 320, 180)
    const go = vi.fn()
    openGame(cards[1]!, 'g1', go)
    const overlay = document.querySelector<HTMLElement>('.tv-open-overlay')!
    await vi.waitFor(() => expect(go).toHaveBeenCalledTimes(1))
    const mine = calls.filter((call) => call.element === overlay)
    const grow = mine[1]!
    expect(grow.options.duration).toBe(450)
    expect(grow.options.ease).toBe('cubicBezier(.2,.8,.2,1)')
    // 1280 x 720 over a 320 x 180 card: both needs agree (4), so it covers the screen exactly.
    expect(grow.final.scale).toBe(4)
    expect(grow.final.translateX).toBe(0 - 300 + (1280 - 320 * 4) / 2)
    expect(grow.final.translateY).toBe(0 - 200 + (720 - 180 * 4) / 2)
  })

  it('the hero of a portrait card is revealed from the card’s rectangle by a clip, in 450 ms (C2)', async () => {
    const cards = stage(3)
    const go = vi.fn()
    openGame(cards[1]!, 'g1', go)
    await vi.waitFor(() => expect(go).toHaveBeenCalledTimes(1))
    document.body.insertAdjacentHTML(
      'beforeend',
      `<section class="tv-details" id="page"><div class="tv-backdrop"></div><h1 class="tv-hero-title">T</h1><div class="tv-hero-actions"><button class="sh-btn--primary">Play</button></div></section>`,
    )
    const page = document.getElementById('page')!
    const backdrop = page.querySelector<HTMLElement>('.tv-backdrop')!
    backdrop.getBoundingClientRect = () => rect(0, 0, 1280, 720)
    Object.defineProperty(backdrop, 'offsetWidth', { value: 1280 })
    function Page() {
      const ref = useRef<HTMLElement>(page)
      useOpenArrival('g1', ref, true)
      return null
    }
    render(createElement(Page))
    // The hero starts as the card's window (280, 200) 160 x 240, and the clip opens to the whole screen.
    expect(backdrop.style.clipPath).toBe(
      'inset(200.0px 840.0px 280.0px 280.0px round 14px)',
    )
    const reveal = calls.find((call) => call.element === backdrop)!
    expect(reveal.final).toEqual({
      clipPath: 'inset(0px 0px 0px 0px round 0px)',
    })
    expect(reveal.options.duration).toBe(450)
    // Nothing about the hero is scaled: only the window onto it opens.
    expect(
      calls.some((call) => call.element === backdrop && 'scale' in call.final),
    ).toBe(false)
  })

  it('a Studio row only fades the other rows; it does not drop them', async () => {
    const cards = stage(3)
    cards.forEach((card) => card.classList.add('tv-list-row'))
    const go = vi.fn()
    openGame(cards[1]!, 'g1', go)
    await vi.waitFor(() => expect(go).toHaveBeenCalled())
    const leaving = calls.filter(
      (call) =>
        call.final.opacity === 0 &&
        call.element !== document.querySelector('.tv-open-overlay'),
    )
    expect(leaving).toHaveLength(2)
    expect(leaving.every((call) => call.final.translateY === undefined)).toBe(
      true,
    )
  })

  it('while a game runs it just opens: no picture, no waiting, nothing locked', () => {
    state.gameRunning = true
    const cards = stage(3)
    const go = vi.fn()
    openGame(cards[0]!, 'g0', go)
    expect(go).toHaveBeenCalledTimes(1)
    expect(document.querySelector('.tv-open-overlay')).toBeNull()
    expect(calls).toHaveLength(0)
    expect(openLocked()).toBe(false)
  })

  it('with reduced motion it opens at once too (the page crossfades in 150 ms by CSS)', () => {
    state.allowed = false
    const cards = stage(3)
    const go = vi.fn()
    openGame(cards[0]!, 'g0', go)
    expect(go).toHaveBeenCalledTimes(1)
    expect(document.querySelector('.tv-open-overlay')).toBeNull()
    expect(calls).toHaveLength(0)
  })

  it('A pressed again while the game is opening does nothing', async () => {
    const cards = stage(3)
    const go = vi.fn()
    openGame(cards[1]!, 'g1', go)
    await vi.waitFor(() => expect(go).toHaveBeenCalledTimes(1))
    openGame(cards[1]!, 'g1', go)
    expect(go).toHaveBeenCalledTimes(1)
    expect(document.querySelectorAll('.tv-open-overlay')).toHaveLength(1)
  })
})
