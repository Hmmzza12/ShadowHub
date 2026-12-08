import { Icon } from '@/components/icons'
import type { LibraryLayout } from '@/lib/appearance-ipc'
import type { LibrarySort } from '@/lib/ipc'
import { requestCouchMode } from '@/features/couch/navigation'
import { SORT_LABELS } from '@/components/library/game-text'
import '@/components/library/library.css'
import { LibraryAddMenu } from './library-add'

const GridIcon = () => (
  <svg
    aria-hidden="true"
    width="16"
    height="16"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
  >
    <rect x="4" y="4" width="6.5" height="6.5" rx="1.5" />
    <rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5" />
    <rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5" />
    <rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5" />
  </svg>
)
const ListIcon = () => (
  <svg
    aria-hidden="true"
    width="16"
    height="16"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
  >
    <path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01" />
  </svg>
)

/**
 * The library's one row of controls (N-DesktopLibrary): search, sort, the Installed toggle,
 * grid or list, TV mode, "+ Add" (scan, add a folder), and the other library tools behind "···".
 */
export function LibraryToolbar({
  search,
  onSearch,
  sort,
  onSort,
  installedOnly,
  onInstalledOnly,
  layout,
  onLayout,
  toolsOpen,
  onTools,
  onAddManually,
}: {
  search: string
  onSearch: (value: string) => void
  sort: LibrarySort
  onSort: (value: LibrarySort) => void
  installedOnly: boolean
  onInstalledOnly: (value: boolean) => void
  layout: LibraryLayout
  onLayout: (value: LibraryLayout) => void
  toolsOpen: boolean
  onTools: () => void
  onAddManually: () => void
}) {
  const grid = layout === 'cover_grid'
  return (
    <div className="sh-library-toolbar">
      <label className="sh-search">
        <svg
          aria-hidden="true"
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
        >
          <circle cx="11" cy="11" r="7" />
          <path d="M20 20l-3.5-3.5" />
        </svg>
        <input
          type="search"
          aria-label="Search library"
          placeholder="Search library"
          maxLength={256}
          value={search}
          onChange={(event) => onSearch(event.currentTarget.value)}
        />
        <kbd className="sh-kbd" aria-hidden="true" title="Search everything">
          Ctrl K
        </kbd>
      </label>
      <span className="sh-select-pill">
        <select
          aria-label="Sort"
          value={sort}
          onChange={(event) => onSort(event.currentTarget.value as LibrarySort)}
        >
          {(Object.keys(SORT_LABELS) as LibrarySort[]).map((value) => (
            <option key={value} value={value}>
              {SORT_LABELS[value]}
            </option>
          ))}
        </select>
        <span aria-hidden="true">▾</span>
      </span>
      <button
        type="button"
        className="sh-pill"
        aria-pressed={installedOnly}
        onClick={() => onInstalledOnly(!installedOnly)}
      >
        {installedOnly ? <span aria-hidden="true">✓ </span> : null}
        Installed
      </button>
      <button
        type="button"
        className="sh-round"
        aria-label="Grid view"
        title="Grid view"
        aria-pressed={grid}
        onClick={() => onLayout('cover_grid')}
      >
        <GridIcon />
      </button>
      <button
        type="button"
        className="sh-round"
        aria-label="List view"
        title="List view"
        aria-pressed={!grid}
        onClick={() => {
          if (grid) onLayout('detailed_list')
        }}
      >
        <ListIcon />
      </button>
      <button
        type="button"
        className="sh-pill"
        onClick={() => requestCouchMode(true)}
      >
        Shadow Mode
      </button>
      <LibraryAddMenu onAddManually={onAddManually} />
      <button
        type="button"
        className="sh-round"
        aria-label="Library tools"
        title="Add games and refresh artwork"
        aria-expanded={toolsOpen}
        aria-controls="sh-library-tools"
        onClick={onTools}
      >
        <Icon name="dots" size={20} />
      </button>
    </div>
  )
}
