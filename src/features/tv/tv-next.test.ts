import { afterEach, describe, expect, it } from 'vitest'
import { gamePlace, tileFor } from './tv-next'
import {
  keptGameGone,
  keptList,
  keptView,
  rememberTvView,
  restoreTvView,
} from './tv-return'

function screen(...ids: string[]) {
  document.body.innerHTML = `<div class="tv-main"><section data-tv-view="favorites"><div class="tv-library__scroller">${ids
    .map((id) => `<button data-game-id="${id}">${id}</button>`)
    .join('')}</div></section></div>`
}
const tile = (id: string) =>
  document.querySelector<HTMLElement>(`[data-game-id="${id}"]`)!
const main = () => document.querySelector('.tv-main')

afterEach(() => {
  document.body.innerHTML = ''
  window.location.hash = '#/elsewhere'
  restoreTvView()
  window.location.hash = ''
})

describe('Shadow Mode goes on with the next game when one leaves its list', () => {
  it('takes the next tile, or the one before at the end', () => {
    screen('a', 'b', 'c')
    const place = gamePlace(tile('b'))!
    const last = gamePlace(tile('c'))!
    expect(tileFor(place, main())).toBe(tile('b'))
    tile('b').remove()
    expect(tileFor(place, main())).toBe(tile('c'))
    tile('c').remove()
    expect(tileFor(last, main())).toBe(tile('a'))
    tile('a').remove()
    expect(tileFor(place, main())).toBeNull()
  })

  it('finds the next game also when the list was drawn again', () => {
    screen('a', 'b', 'c')
    const place = gamePlace(tile('b'))!
    screen('a', 'c')
    expect(tileFor(place, main())).toBe(tile('c'))
  })

  it('knows nothing of a place that is no game', () => {
    screen('a')
    expect(gamePlace(main())).toBeNull()
    expect(gamePlace(null)).toBeNull()
  })

  it('keeps the filter of the screen a game was opened from, and only for that screen', () => {
    window.location.hash = '#/tv/library'
    screen('a', 'b')
    tile('a').focus()
    rememberTvView('a')
    expect(keptList()).toBe('favorites')
    window.location.hash = '#/tv'
    expect(keptList()).toBeUndefined()
  })

  it('comes back to the next game after one was removed on its own page', () => {
    window.location.hash = '#/tv/library'
    screen('a', 'b', 'c')
    tile('b').focus()
    rememberTvView('b')
    expect(keptGameGone('other')).toBeNull()
    expect(keptGameGone('b')).toBe('c')
    expect(keptView()).toMatchObject({ gameId: 'c', others: ['a'] })
    screen('a', 'c')
    restoreTvView()
    expect(document.activeElement).toBe(tile('c'))
  })
})
