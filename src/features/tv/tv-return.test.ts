import { afterEach, describe, expect, it, vi } from 'vitest'
import { keptView, rememberTvView, restoreTvView } from './tv-return'

function screen() {
  document.body.innerHTML = `<div class="tv-main"><div class="tv-library__scroller"><button data-game-id="g-7">A</button></div></div>`
  const scroller = document.querySelector<HTMLElement>('.tv-library__scroller')!
  // jsdom has no layout: say that this list scrolls.
  Object.defineProperty(scroller, 'scrollHeight', { value: 2000 })
  Object.defineProperty(scroller, 'clientHeight', { value: 500 })
  scroller.style.overflowY = 'auto'
  return scroller
}

afterEach(() => {
  document.body.innerHTML = ''
  window.location.hash = ''
  vi.useRealTimers()
})

describe('B from a game page returns to the same screen, scroll and tile', () => {
  it('keeps the scroll of every list when a game opens, and restores it with the tile focused', () => {
    window.location.hash = '#/tv/library'
    const scroller = screen()
    scroller.scrollTop = 840
    rememberTvView('g-7')
    expect(keptView()).toMatchObject({ gameId: 'g-7', view: '#/tv/library' })
    // The screen is built again from the top, as a returning page is.
    scroller.scrollTop = 0
    restoreTvView()
    expect(scroller.scrollTop).toBe(840)
    expect(document.activeElement).toBe(
      document.querySelector('[data-game-id="g-7"]'),
    )
    expect(keptView()).toBeNull()
  })

  it('does nothing when the screen that came back is another one', () => {
    window.location.hash = '#/tv/library'
    const scroller = screen()
    scroller.scrollTop = 300
    rememberTvView('g-7')
    window.location.hash = '#/tv'
    scroller.scrollTop = 0
    restoreTvView()
    expect(scroller.scrollTop).toBe(0)
    expect(keptView()).toBeNull()
  })

  it('waits for a tile that is drawn later (a virtualised list), then focuses it', () => {
    vi.useFakeTimers()
    window.location.hash = '#/tv/library'
    const scroller = screen()
    scroller.scrollTop = 500
    rememberTvView('g-7')
    document.querySelector('[data-game-id="g-7"]')?.remove()
    scroller.scrollTop = 0
    restoreTvView()
    expect(scroller.scrollTop).toBe(500)
    const late = document.createElement('button')
    late.dataset.gameId = 'g-7'
    scroller.appendChild(late)
    vi.advanceTimersByTime(200)
    expect(document.activeElement).toBe(late)
  })
})
