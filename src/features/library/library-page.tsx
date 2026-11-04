import { useEffect, useMemo, useRef, useState } from 'react'
import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import { LibraryGrid } from './virtual-library-grid'
import { libraryIpc } from '@/lib/ipc'
import type { LibraryItem } from '@/lib/ipc'
import { MergeControls } from './merge-controls'
import { GameAssociations } from './game-associations'
import { CollectionToolbar } from './collection-toolbar'
import { useAppearance } from '@/features/appearance/appearance-context'
import { useNavigate, useSearch } from '@tanstack/react-router'

const PAGE_SIZE = 100
const LIBRARY_QUERY_KEY = ['library', 'pages'] as const

/**
 * The filter lives in the URL (?filter=…) so the sidebar and Ctrl K can set it; a search can be
 * handed in the same way (?q=…), and the route remounts the page when it changes.
 */
export function LibraryPage({
  initialSearch = '',
}: {
  initialSearch?: string
}) {
  const { appearance } = useAppearance()
  const navigate = useNavigate()
  const params = useSearch({ strict: false }) as { filter?: string }
  const filter = params.filter ?? 'all'
  const setFilter = (value: string) =>
    void navigate({
      to: '/library',
      search: value === 'all' ? {} : { filter: value },
    })
  const [search, setSearch] = useState(initialSearch)
  const [searchTerm, setSearchTerm] = useState(initialSearch)
  useEffect(() => {
    const timer = setTimeout(() => setSearchTerm(search), 250)
    return () => clearTimeout(timer)
  }, [search])
  const [selected, setSelected] = useState<LibraryItem[]>([])
  const [selectionRevision, setSelectionRevision] = useState(0)
  const [inspected, setInspected] = useState<{
    game: LibraryItem
    revision: number
  } | null>(null)
  const queryClient = useQueryClient()
  const previousRevision = useRef<number | undefined>(undefined)
  const library = useInfiniteQuery({
    queryKey: [...LIBRARY_QUERY_KEY, filter, searchTerm],
    initialPageParam: 0,
    queryFn: ({ pageParam }) =>
      libraryIpc.page(pageParam, PAGE_SIZE, filter, searchTerm),
    getNextPageParam: (lastPage, pages) => {
      const loaded = pages.reduce((total, page) => total + page.items.length, 0)
      return loaded < lastPage.total ? loaded : undefined
    },
    retry: false,
  })
  const revision = useQuery({
    queryKey: ['library', 'revision'],
    queryFn: libraryIpc.revision,
    refetchInterval: 1_000,
    retry: false,
  })
  const sourceStatuses = useQuery({
    queryKey: ['sources', 'scan-statuses'],
    queryFn: libraryIpc.sourceStatuses,
    refetchInterval: 1_000,
    retry: false,
  })

  useEffect(() => {
    if (revision.data === undefined) return
    if (
      previousRevision.current !== undefined &&
      previousRevision.current !== revision.data
    ) {
      void queryClient.invalidateQueries({ queryKey: LIBRARY_QUERY_KEY })
    }
    previousRevision.current = revision.data
  }, [queryClient, revision.data])

  const items = useMemo(
    () => library.data?.pages.flatMap((page) => page.items) ?? [],
    [library.data],
  )
  const total = library.data?.pages[0]?.total ?? 0
  const sourceProblems =
    sourceStatuses.data?.filter(
      (status) => status.state === 'failed' || status.state === 'partial',
    ) ?? []

  return (
    <section className="library-view" aria-labelledby="library-title">
      <header className="library-header">
        <div>
          <h1 id="library-title">Library</h1>
          <p>
            {total === 0
              ? 'Your cached collection is ready when a source is refreshed.'
              : `${total.toLocaleString()} ${total === 1 ? 'game' : 'games'} cached locally`}
          </p>
        </div>
      </header>
      <CollectionToolbar
        filter={filter}
        search={search}
        onFilter={(value) => {
          setFilter(value)
          setSelected([])
        }}
        onSearch={setSearch}
      />
      <MergeControls
        selected={selected}
        revision={selectionRevision}
        onClear={() => setSelected([])}
      />
      {inspected ? (
        <GameAssociations
          key={inspected.game.id}
          game={inspected.game}
          revision={inspected.revision}
          onClose={() => setInspected(null)}
        />
      ) : null}

      {sourceProblems.length > 0 ? (
        <div className="source-warning" role="status">
          <strong>Some sources need attention.</strong>
          <span>
            Cached games remain available. {sourceProblems[0]?.errorMessage}
          </span>
        </div>
      ) : null}

      {library.isPending ? <LibrarySkeleton /> : null}
      {library.isError && items.length === 0 ? (
        <div className="library-state" role="alert">
          <h2>Library unavailable</h2>
          <p>
            The local database could not be read. Restart SHADOW HUB and try
            again.
          </p>
          <button type="button" onClick={() => void library.refetch()}>
            Try again
          </button>
        </div>
      ) : null}
      {!library.isPending && !library.isError && total === 0 ? (
        <div className="library-state">
          <h2>
            {filter === 'all' && !searchTerm
              ? 'No games yet'
              : 'No matching games'}
          </h2>
          <p>
            Add a personal game, change your filters, or configure a source in
            Settings and refresh.
          </p>
        </div>
      ) : null}
      {items.length > 0 ? (
        <>
          {library.isRefetchError ? (
            <p className="inline-error" role="status">
              The cached library is shown, but the latest database refresh
              failed.
            </p>
          ) : null}
          <LibraryGrid
            layout={appearance.libraryLayout}
            tileSize={appearance.tileSize}
            onInspect={(game) =>
              setInspected({
                game,
                revision: library.data?.pages[0]?.revision ?? 0,
              })
            }
            selectedIds={selected.map((game) => game.id)}
            onSelect={(game) => {
              if (selected.length === 0)
                setSelectionRevision(library.data?.pages[0]?.revision ?? 0)
              setSelected((current) =>
                current.some((item) => item.id === game.id)
                  ? current.filter((item) => item.id !== game.id)
                  : [...current, game],
              )
            }}
            items={items}
            total={total}
            hasNextPage={library.hasNextPage}
            isFetchingNextPage={library.isFetchingNextPage}
            fetchNextPage={() => void library.fetchNextPage()}
          />
        </>
      ) : null}
    </section>
  )
}

function LibrarySkeleton() {
  return (
    <div
      className="library-skeleton"
      aria-label="Loading library"
      role="status"
    >
      {Array.from({ length: 8 }, (_, index) => (
        <div className="skeleton-card" key={index} />
      ))}
    </div>
  )
}
