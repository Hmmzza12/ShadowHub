import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setMotionConditions } from '@/features/motion/motion'
import { follow } from './row-centre'
import { moveFocus } from './spatial'

const WIDTH = 100
const VIEW = 500

/** A row of games as wide as five of them, with a layout that follows its scroll. */
function row(count: number, scale = 1) {
  const scope = document.createElement('div')
  scope.setAttribute('data-couch-scope', '')
  const items = document.createElement('div')
  items.style.overflowX = 'auto'
  let left = 0
  Object.defineProperties(items, {
    scrollWidth: { value: count * WIDTH },
    clientWidth: { value: VIEW },
    offsetWidth: { value: VIEW },
    scrollLeft: {
      get: () => left,
      set: (value: number) => {
        left = Math.max(0, Math.min(value, count * WIDTH - VIEW))
      },
    },
  })
  const box = (x: number, width: number) =>
    ({ left: x, top: 0, width, height: 150 }) as DOMRect
  items.getBoundingClientRect = () => box(0, VIEW * scale)
  const tiles = Array.from({ length: count }, (_, index) => {
    const tile = document.createElement('button')
    tile.getBoundingClientRect = () =>
      box((index * WIDTH - left) * scale, WIDTH * scale)
    tile.getClientRects = () => [{}] as unknown as DOMRectList
    items.append(tile)
    return tile
  })
  scope.append(items)
  document.body.append(scope)
  /** Where the focused tile's middle is on the screen, in the row's own pixels. */
  const focusAt = () => {
    const index = tiles.indexOf(document.activeElement as HTMLButtonElement)
    return index * WIDTH + WIDTH / 2 - left
  }
  return { items, tiles, focusAt }
}

afterEach(() => {
  document.body.innerHTML = ''
  vi.useRealTimers()
})

describe('moving along a row', () => {
  it.each([1, 1.5, 3])(
    'goes to the middle, stays there while the row slides, and on to the right at its end (canvas × %s)',
    (scale) => {
      const { tiles, focusAt } = row(12, scale)
      tiles[0]!.focus()
      const places = [focusAt()]
      for (let step = 1; step < 12; step += 1) {
        moveFocus('right')
        expect(tiles[step]).toHaveFocus()
        places.push(focusAt())
      }
      expect(places).toEqual([
        50, 150, 250, 250, 250, 250, 250, 250, 250, 250, 350, 450,
      ])
      // Back again: the same from the other side.
      const back = []
      for (let step = 10; step >= 0; step -= 1) {
        moveFocus('left')
        back.push(focusAt())
      }
      expect(back).toEqual([
        350, 250, 250, 250, 250, 250, 250, 250, 250, 150, 50,
      ])
    },
  )

  it('leaves a row that fits the screen where it is', () => {
    const { items, tiles, focusAt } = row(5)
    tiles[0]!.focus()
    moveFocus('right')
    expect(items.scrollLeft).toBe(0)
    expect(focusAt()).toBe(150)
  })
})

describe('the slide', () => {
  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'],
    })
    setMotionConditions({ ignoreSystem: true, gameRunning: false })
  })

  it('is one even movement while a direction is held, and ends', () => {
    const { items, tiles, focusAt } = row(60)
    tiles[4]!.focus()
    const steps: number[] = []
    let last = 0
    // A tile every 6 frames (about 100 ms), as while a direction is held.
    for (let frame = 0; frame < 240; frame += 1) {
      if (frame % 6 === 0) moveFocus('right')
      vi.advanceTimersToNextFrame()
      steps.push(items.scrollLeft - last)
      last = items.scrollLeft
    }
    const held = steps.slice(60)
    // Never back, never still, and never a jump: about a tile in 6 frames, spread over them.
    expect(Math.min(...held)).toBeGreaterThan(8)
    expect(Math.max(...held)).toBeLessThan(26)
    for (let frame = 0; frame < 60; frame += 1) vi.advanceTimersToNextFrame()
    expect(focusAt()).toBeCloseTo(250, 0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('never swings past the tile', () => {
    let state = { at: 0, speed: 0 }
    for (let frame = 0; frame < 120; frame += 1) {
      state = follow(state.at, state.speed, 300, 1 / 60)
      expect(state.at).toBeLessThanOrEqual(300.001)
    }
    expect(state.at).toBeCloseTo(300, 1)
  })
})
