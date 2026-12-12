import { afterEach, describe, expect, it } from 'vitest'
import {
  backLocation,
  gameOrigin,
  noteLocation,
  originLabel,
} from './game-origin'

afterEach(() => gameOrigin.set(null))

describe('Back from a game page returns to the view it was opened from', () => {
  it('keeps the address a game was opened from, with its filter and search', () => {
    noteLocation(
      { pathname: '/library', search: { filter: 'favorites', q: 'ash' } },
      { pathname: '/game/g-1', search: {} },
    )
    expect(gameOrigin.get()).toEqual({
      pathname: '/library',
      search: { filter: 'favorites', q: 'ash' },
    })
    expect(backLocation(gameOrigin.get())).toEqual({
      pathname: '/library',
      search: { filter: 'favorites', q: 'ash' },
    })
  })

  it('keeps the first view when one game leads to another, and ignores moves between other pages', () => {
    noteLocation(
      { pathname: '/library', search: { filter: 'collection:c1' } },
      { pathname: '/game/g-1', search: {} },
    )
    noteLocation(
      { pathname: '/game/g-1', search: {} },
      { pathname: '/game/g-2', search: {} },
    )
    expect(gameOrigin.get()?.search).toEqual({ filter: 'collection:c1' })
    noteLocation(
      { pathname: '/library', search: {} },
      { pathname: '/settings', search: {} },
    )
    expect(gameOrigin.get()?.search).toEqual({ filter: 'collection:c1' })
  })

  it('goes to the library when the game was not opened from a view', () => {
    expect(backLocation(null)).toEqual({ pathname: '/library', search: {} })
    expect(backLocation({ pathname: '/', search: {} })).toEqual({
      pathname: '/library',
      search: {},
    })
  })

  it('returns to the Store (or any other page) it came from', () => {
    noteLocation(
      { pathname: '/discover/store', search: {} },
      { pathname: '/game/g-9', search: {} },
    )
    expect(backLocation(gameOrigin.get()).pathname).toBe('/discover/store')
  })
})

describe('the Back link names the view', () => {
  const names = {
    collections: new Map([['c1', 'Souls-likes']]),
    sources: new Map([['steam-main', 'Steam']]),
  }
  it('names lists, collections, stores, searches and pages', () => {
    const label = (pathname: string, search: Record<string, unknown> = {}) =>
      originLabel({ pathname, search }, names)
    expect(label('/library')).toBe('Library')
    expect(label('/library', { filter: 'favorites' })).toBe('Favorites')
    expect(label('/library', { filter: 'backlog' })).toBe('Want to play')
    expect(label('/library', { filter: 'collection:c1' })).toBe('Souls-likes')
    expect(label('/library', { filter: 'collection:zz' })).toBe('Collection')
    expect(label('/library', { filter: 'source:steam-main' })).toBe('Steam')
    expect(label('/library', { q: 'ash' })).toBe('Search results')
    expect(label('/discover/store')).toBe('Store')
    expect(label('/discover/wishlist')).toBe('Wishlist')
    expect(label('/settings')).toBe('Settings')
  })
})
