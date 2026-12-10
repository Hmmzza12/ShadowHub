import { createContext } from 'react'

/** The filter and the search the library was showing (the address's `?filter=` and `?q=`). */
export interface KeptLibrarySearch {
  filter?: string
  q?: string
}

/**
 * D94: the library stays mounted, out of sight, under a game's page, so that going back shows it at once with its
 * scroll, its selection and its decoded covers. The address then belongs to the game's page, so the shell hands
 * the library the filter and the search it had. Null while the library is the page on show: it reads the address.
 */
export const LibrarySearchContext = createContext<KeptLibrarySearch | null>(
  null,
)
