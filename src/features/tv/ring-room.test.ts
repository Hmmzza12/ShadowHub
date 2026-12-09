import { describe, expect, it } from 'vitest'
import { declarations, readCss } from '@/test/css-rules'

/**
 * D74: when an arrow key or the pad scrolls a game or a row into view, it stops flush with the edge of the
 * scroller, and the focus ring (6 px outside the art) would be cut by it. Every scroller that games or
 * rows are moved through says how much room to leave (scroll-padding).
 */
const tv = readCss('src/features/tv/tv.css')
const store = readCss('src/features/tv/tv-store.css')
const studioStore = readCss('src/features/tv/tv-store-studio.css')
const library = readCss('src/components/library/library.css')

const SCROLLERS: [string, string, string][] = [
  ['Shadow Mode Home: a row of games', 'tv', '.tv-row__items'],
  ['Shadow Mode Library: the grid', 'tv', '.tv-library__scroller'],
  ['Shadow Mode Library: landscape rows', 'tv', '.tv-library__rows'],
  ['Shadow Mode Store: the grid', 'store', '.tv-store__grid'],
  ['Shadow Mode Store (Studio): the list', 'studioStore', '.tv-sstore__list'],
  ['Shadow Mode Wishlist: the list', 'store', '.tv-wishlist__list'],
  ['Shadow Mode Collections: the lists', 'tv', '.tv-collections__lists'],
  ['Shadow Mode Collections: the open one', 'tv', '.tv-collections__open'],
  [
    'Shadow Mode Collections (carousel): the lists',
    'tv',
    '.tv-collections--carousel .tv-collections__lists',
  ],
  [
    'Shadow Mode Collections (carousel): the games',
    'tv',
    '.tv-collections--carousel .tv-collections__games',
  ],
  ['Shadow Mode Search: the results', 'tv', '.tv-search__results'],
  ['the desktop Library: the grid', 'library', '.sh-library-scroller'],
]
const SHEETS = { tv, store, studioStore, library }

describe('room for the focus ring at the edge of every scroller', () => {
  it.each(SCROLLERS)('%s', (_name, sheet, selector) => {
    const body = declarations(SHEETS[sheet as keyof typeof SHEETS], selector)
    const padding = /scroll-padding:\s*(\d+)px/.exec(body)
    expect(padding, `${selector} has scroll-padding`).not.toBeNull()
    // More than the 6 px the ring is drawn outside the art.
    expect(Number(padding![1])).toBeGreaterThanOrEqual(12)
  })
})
