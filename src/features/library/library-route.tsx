import { useContext } from 'react'
import { useSearch } from '@tanstack/react-router'
import { LibraryPage } from './library-page'
import { LibrarySearchContext } from './library-search'

/** Remounts the library page when a search is handed in (?q=…, from Ctrl K). */
export function LibraryRoute() {
  const kept = useContext(LibrarySearchContext)
  const live = useSearch({ strict: false }) as { q?: string }
  const { q } = kept ?? live
  return <LibraryPage key={q ?? ''} initialSearch={q ?? ''} />
}
