import { useSearch } from '@tanstack/react-router'
import { LibraryPage } from './library-page'

/** Remounts the library page when a search is handed in (?q=…, from Ctrl K). */
export function LibraryRoute() {
  const { q } = useSearch({ strict: false }) as { q?: string }
  return <LibraryPage key={q ?? ''} initialSearch={q ?? ''} />
}
