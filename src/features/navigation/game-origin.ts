/**
 * Back from a game's page returns to the view the game was opened from, exactly as it was: the same list, filter and
 * search (the address's `?filter=` and `?q=`), and so on for any other page. The shell notes the address it left when a
 * game's page opens (`noteLocation`); Back asks for it (`backLocation`) and names it (`originLabel`).
 */

import { systemName } from '@/features/settings/emulator-systems'
export interface GameOrigin {
  pathname: string
  search: Record<string, unknown>
}

let origin: GameOrigin | null = null

export const gameOrigin = {
  get: () => origin,
  set: (next: GameOrigin | null) => {
    origin = next
  },
}

const isGame = (pathname: string) => pathname.startsWith('/game/')

/**
 * The shell calls this with each address it shows. When a game's page opens from anything that is not a game's page,
 * the address it came from is kept; from one game's page to another it stays what it was.
 */
export function noteLocation(
  previous: GameOrigin | null,
  next: GameOrigin,
): void {
  if (!previous || !isGame(next.pathname) || isGame(previous.pathname)) return
  origin = { pathname: previous.pathname, search: previous.search }
}

/** Where Back goes: the view the game was opened from, or the library when it was not opened from one. */
export function backLocation(kept: GameOrigin | null): GameOrigin {
  if (!kept || kept.pathname === '/' || isGame(kept.pathname))
    return { pathname: '/library', search: {} }
  return kept
}

const LIST_NAMES: Record<string, string> = {
  all: 'All games',
  recent: 'Recently played',
  favorites: 'Favorites',
  installed: 'Installed',
  owned: 'Owned',
  wanted: 'Wanted',
  backlog: 'Want to play',
  playing: 'Playing',
  completed: 'Beaten',
  hidden: 'Hidden games',
  unmatched: 'Needs a match',
}
const PAGE_NAMES: Record<string, string> = {
  store: 'Store',
  wishlist: 'Wishlist',
  stats: 'Stats',
  saves: 'Saves',
}

/** What the Back link says: the name of the view it goes to. */
export function originLabel(
  location: GameOrigin,
  names: {
    collections?: ReadonlyMap<string, string>
    sources?: ReadonlyMap<string, string>
  } = {},
): string {
  const { pathname, search } = location
  if (pathname === '/library') {
    const filter = typeof search.filter === 'string' ? search.filter : ''
    const query = typeof search.q === 'string' ? search.q.trim() : ''
    if (filter.startsWith('collection:'))
      return (
        names.collections?.get(filter.slice('collection:'.length)) ??
        'Collection'
      )
    if (filter.startsWith('source:'))
      return names.sources?.get(filter.slice('source:'.length)) ?? 'Library'
    if (filter.startsWith('platform:'))
      return systemName(filter.slice('platform:'.length))
    if (filter && LIST_NAMES[filter]) return LIST_NAMES[filter]
    if (query) return 'Search results'
    return 'Library'
  }
  if (pathname.startsWith('/discover/'))
    return PAGE_NAMES[pathname.slice('/discover/'.length)] ?? 'Back'
  if (pathname.startsWith('/settings')) return 'Settings'
  return 'Library'
}
