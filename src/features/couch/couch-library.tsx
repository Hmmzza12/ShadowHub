import { useEffect, useState } from 'react'
import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { libraryIpc } from '@/lib/ipc'
import { CouchGrid } from './couch-grid'
import { VirtualKeyboard } from './virtual-keyboard'

const filters = [
  ['all', 'All games'],
  ['favorites', 'Favorites'],
  ['installed', 'Installed'],
  ['owned', 'Owned'],
  ['wanted', 'Wishlist'],
  ['backlog', 'Backlog'],
  ['playing', 'Playing'],
  ['completed', 'Completed'],
  ['recent', 'Recent'],
] as const
interface Navigation {
  filter: string
  search: string
  focusedId?: string
}
export function CouchLibrary() {
  const client = useQueryClient()
  const navigate = useNavigate()
  const [navigation, setNavigation] = useState<Navigation>(
    () =>
      client.getQueryData(['couch-navigation']) ?? {
        filter: 'all',
        search: '',
      },
  )
  const [keyboard, setKeyboard] = useState(false)
  useEffect(() => {
    if (navigation.focusedId) return
    const frame = requestAnimationFrame(() =>
      document
        .querySelector<HTMLElement>('.couch-library [data-focus-default]')
        ?.focus(),
    )
    return () => cancelAnimationFrame(frame)
  }, [navigation.focusedId])
  const query = useInfiniteQuery({
    queryKey: ['library', 'couch', navigation.filter, navigation.search],
    initialPageParam: 0,
    queryFn: ({ pageParam }) =>
      libraryIpc.page(pageParam, 100, navigation.filter, navigation.search),
    getNextPageParam: (last, pages) => {
      const loaded = pages.reduce((sum, page) => sum + page.items.length, 0)
      return last.items.length && loaded < last.total ? loaded : undefined
    },
  })
  const revision = useQuery({
    queryKey: ['library', 'revision'],
    queryFn: libraryIpc.revision,
    refetchInterval: 2000,
  })
  useEffect(() => {
    if (
      revision.data !== undefined &&
      (query.data?.pages[0]?.revision ?? revision.data) < revision.data
    )
      void client.invalidateQueries({ queryKey: ['library', 'couch'] })
  }, [revision.data, query.data?.pages, client])
  const update = (next: Navigation) => {
    setNavigation(next)
    client.setQueryData(['couch-navigation'], next)
  }
  const items = query.data?.pages.flatMap((p) => p.items) ?? []
  const filterIndex = filters.findIndex(([id]) => id === navigation.filter)
  const changeFilter = (index: number) =>
    update({
      ...navigation,
      filter: filters[(index + filters.length) % filters.length]![0],
      focusedId: undefined,
    })
  return (
    <section className="couch-library">
      <div className="couch-heading">
        <div>
          <h1>Your collection</h1>
          <p>
            {query.data?.pages[0]?.total ?? 0} games ·{' '}
            {navigation.search
              ? `Search: ${navigation.search}`
              : 'Ready when you are'}
          </p>
        </div>
        <button
          data-focus-default
          data-action="search"
          onClick={() => setKeyboard(true)}
        >
          Search
        </button>
      </div>
      <nav className="couch-filters" aria-label="Collection filters">
        {filters.map(([id, label]) => (
          <button
            key={id}
            aria-pressed={navigation.filter === id}
            onClick={() =>
              update({ ...navigation, filter: id, focusedId: undefined })
            }
          >
            {label}
          </button>
        ))}
      </nav>
      <div className="couch-actions">
        <button
          data-action="previous"
          onClick={() => changeFilter(filterIndex - 1)}
        >
          Previous filter
        </button>
        <button
          data-action="next"
          onClick={() => changeFilter(filterIndex + 1)}
        >
          Next filter
        </button>
        {navigation.search && (
          <button
            onClick={() =>
              update({ ...navigation, search: '', focusedId: undefined })
            }
          >
            Clear search
          </button>
        )}
      </div>
      {query.isPending ? (
        <p role="status">Loading cached library…</p>
      ) : query.isError ? (
        <p role="alert">
          Library unavailable.{' '}
          <button onClick={() => void query.refetch()}>Retry</button>
        </p>
      ) : !items.length ? (
        <p>
          No games in this view. Change a filter or search. Add sources in
          desktop Settings.
        </p>
      ) : (
        <CouchGrid
          key={`${navigation.filter}:${navigation.search}`}
          items={items}
          total={query.data.pages[0]?.total ?? 0}
          fetching={query.isFetchingNextPage}
          loadMore={() => {
            if (query.hasNextPage) void query.fetchNextPage()
          }}
          restoreId={navigation.focusedId}
          remember={(id) =>
            client.setQueryData(['couch-navigation'], {
              ...navigation,
              focusedId: id,
            })
          }
          open={(gameId) =>
            void navigate({ to: '/couch/game/$gameId', params: { gameId } })
          }
        />
      )}
      {keyboard && (
        <VirtualKeyboard
          initial={navigation.search}
          onClose={() => setKeyboard(false)}
          onSubmit={(search) => {
            update({ ...navigation, search, focusedId: undefined })
            setKeyboard(false)
          }}
        />
      )}
    </section>
  )
}
