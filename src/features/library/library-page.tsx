import { systemName } from '@/features/settings/emulator-systems'
import { useGlassGame } from '@/features/appearance/glass/glass-store'
import { StudioColumns } from './studio-columns'
import { LibrarySearchContext } from './library-search'
import { useContext, useEffect, useMemo, useRef, useState } from 'react'
import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { Button } from '@/components/feedback/button'
import {
  useAppearance,
  useIsAurora,
  useIsStudio,
} from '@/features/appearance/appearance-context'
import { useCollections, useLibraryCounts } from '@/features/shell/shell-data'
import { appearanceIpc, type LibraryLayout } from '@/lib/appearance-ipc'
import { libraryIpc, type LibraryItem, type LibrarySort } from '@/lib/ipc'
import {
  useLaunchStatuses,
  useNow,
  useScanStatuses,
  useSourceDescriptors,
} from './library-data'
import {
  FilterEmpty,
  FirstRunEmpty,
  LibrarySkeleton,
  ScanDone,
  ScanProgress,
  StoreProblems,
} from './library-states'
import { LibraryToolbar } from './library-toolbar'
import { HiddenGamesList } from './hidden-games'
import { AddGameWindow } from './add-game-window'
import { MergeControls } from './merge-controls'
import { librarySelection, useLibrarySelection } from './selection'
import { LibraryGrid } from './virtual-library-grid'
import { ArtworkProgress } from './artwork-progress'
import { ContinueBanner } from './continue-banner'
import { SaveSuggestions } from './save-suggestions'
import { VersionNote } from './version-note'
import '@/components/library/library.css'
import { whileBusy } from '@/lib/poll'

const PAGE_SIZE = 100
const LIBRARY_QUERY_KEY = ['library', 'pages'] as const

const LIST_TITLES: Record<string, string> = {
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

/** Focus follows the selection from one tile to another; it is never taken from anything else (a field, a menu). */
function focusSelected() {
  const { game } = librarySelection.get()
  const active = document.activeElement
  const free =
    !active ||
    active === document.body ||
    active.closest('.sh-library [data-flip]')
  if (game && free)
    document
      .querySelector<HTMLElement>(
        `.sh-library [data-flip="${CSS.escape(game.id)}"]`,
      )
      ?.focus({ preventScroll: true })
}
/** Undo: the game is in the list again and its place in view. */
function revealed() {
  librarySelection.shownAgain()
  setTimeout(focusSelected, 60)
}

/**
 * The library (N-DesktopLibrary, Batch C states). The list lives in the URL (?filter=…) so the
 * sidebar and Ctrl K can set it; a search can be handed in the same way (?q=…), and the route
 * remounts the page when it changes. Sort, the Installed toggle and grid or list are remembered
 * per PC.
 */
export function LibraryPage({
  initialSearch = '',
}: {
  initialSearch?: string
}) {
  const { appearance, replace } = useAppearance()
  const aurora = useIsAurora()
  const studio = useIsStudio()
  const navigate = useNavigate()
  const live = useSearch({ strict: false }) as { filter?: string }
  // D94: under a game's page the address is the game's; the library keeps the filter it had.
  const params = useContext(LibrarySearchContext) ?? live
  const filter = params.filter ?? 'all'
  const sort = appearance.librarySort
  const installedOnly = appearance.libraryInstalledOnly
  const [search, setSearch] = useState(initialSearch)
  const [searchTerm, setSearchTerm] = useState(initialSearch)
  useEffect(() => {
    const timer = setTimeout(() => setSearchTerm(search), 250)
    return () => clearTimeout(timer)
  }, [search])
  const [adding, setAdding] = useState(false)
  const [checked, setChecked] = useState<LibraryItem[]>([])
  const [checkedRevision, setCheckedRevision] = useState(0)
  const selection = useLibrarySelection()
  useGlassGame(selection.game)
  const queryClient = useQueryClient()
  const previousRevision = useRef<number | undefined>(undefined)

  const library = useInfiniteQuery({
    queryKey: [...LIBRARY_QUERY_KEY, filter, searchTerm, sort, installedOnly],
    initialPageParam: 0,
    queryFn: ({ pageParam }) =>
      libraryIpc.page(pageParam, PAGE_SIZE, filter, searchTerm, {
        sort,
        installedOnly,
      }),
    getNextPageParam: (lastPage, pages) => {
      const loaded = pages.reduce((total, page) => total + page.items.length, 0)
      return loaded < lastPage.total ? loaded : undefined
    },
    retry: false,
  })
  const revision = useQuery({
    queryKey: ['library', 'revision'],
    queryFn: libraryIpc.revision,
    refetchInterval: whileBusy(1_000),
    retry: false,
  })
  const counts = useLibraryCounts()
  const collections = useCollections()
  const descriptors = useSourceDescriptors()
  const scans = useScanStatuses()
  const launches = useLaunchStatuses()
  const now = useNow(
    launches.data?.some((status) => status.state === 'running') ?? false,
  )
  // The last hidden game was shown again: the sidebar entry is gone, so the
  // empty Hidden games view goes back to All games (as TV does).
  const hiddenLeft = counts.data?.hidden
  const unmatchedLeft = counts.data?.unmatched
  useEffect(() => {
    if (
      (filter === 'hidden' && hiddenLeft === 0) ||
      (filter === 'unmatched' && unmatchedLeft === 0)
    )
      void navigate({ to: '/library', search: {}, replace: true })
  }, [filter, hiddenLeft, unmatchedLeft, navigate])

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
  const listKey = [filter, searchTerm, sort, installedOnly].join('|')
  useEffect(() => librarySelection.refresh(items, listKey), [items, listKey])
  // The next game took the place of one that left: it has focus too, unless something else does. Under a game's page
  // that waits until the library is back.
  const away = useContext(LibrarySearchContext) !== null
  const handled = useRef(selection.moved)
  useEffect(() => {
    if (away || handled.current === selection.moved) return
    handled.current = selection.moved
    const timer = setTimeout(focusSelected, 60)
    return () => clearTimeout(timer)
  }, [away, selection.moved])

  const firstPage = library.data?.pages[0]
  const total = firstPage?.total ?? 0
  const unfilteredTotal = firstPage?.unfilteredTotal ?? total
  const installedTotal = firstPage?.installedTotal ?? 0

  const names = useMemo(() => {
    const map = new Map<string, string>()
    for (const source of descriptors.data ?? [])
      map.set(source.sourceInstanceId, source.displayName)
    for (const source of counts.data?.sources ?? [])
      map.set(source.sourceInstanceId, source.displayName)
    return map
  }, [counts.data, descriptors.data])

  const sourceId = filter.startsWith('source:') ? filter.slice(7) : null
  const collectionId = filter.startsWith('collection:')
    ? filter.slice(11)
    : null
  const platform = filter.startsWith('platform:') ? filter.slice(9) : null
  const title =
    LIST_TITLES[filter] ??
    (sourceId ? names.get(sourceId) : undefined) ??
    (platform ? systemName(platform) : undefined) ??
    (collectionId
      ? collections.data?.find((collection) => collection.id === collectionId)
          ?.name
      : undefined) ??
    'Library'

  const scanStatuses = scans.data ?? []
  const scanning = scanStatuses.some(
    (status) => status.state === 'queued' || status.state === 'running',
  )
  // D66 (24): a finished scan that found games ends in a check and "+N games" for a few seconds.
  const [scanAdded, setScanAdded] = useState<number | null>(null)
  const scanBase = useRef<number | null>(null)
  const wasScanning = useRef(false)
  const known = counts.data?.all
  useEffect(() => {
    if (scanning && !wasScanning.current) scanBase.current = known ?? null
    if (!scanning && wasScanning.current) {
      const added =
        scanBase.current === null || known === undefined
          ? 0
          : known - scanBase.current
      scanBase.current = null
      if (added > 0) setScanAdded(added)
    }
    wasScanning.current = scanning
  }, [scanning, known])
  useEffect(() => {
    if (scanAdded === null) return
    const timer = setTimeout(() => setScanAdded(null), 4000)
    return () => clearTimeout(timer)
  }, [scanAdded])
  // A store that read everything but can't confirm its list is complete (EA) is not a problem.
  const problems = scanStatuses.filter(
    (status) =>
      (status.state === 'failed' || status.state === 'partial') &&
      status.errorCode !== 'COVERAGE_UNPROVEN' &&
      (sourceId === null || status.sourceInstanceId === sourceId),
  )

  const saveView = (nextSort: LibrarySort, nextInstalled: boolean) => {
    const previous = appearance
    replace({
      ...appearance,
      librarySort: nextSort,
      libraryInstalledOnly: nextInstalled,
    })
    // "Your rating" is a sort for the session: the setting that remembers the sort cannot hold it.
    if (nextSort === 'rating') return
    appearanceIpc
      .setLibraryView(nextSort, nextInstalled)
      .then(replace)
      .catch(() => replace(previous))
  }
  const setLayout = (libraryLayout: LibraryLayout) => {
    const previous = appearance
    replace({ ...appearance, libraryLayout })
    appearanceIpc
      .update({
        themeId: appearance.resolvedThemeId,
        libraryLayout,
        tileSize: appearance.tileSize,
        reduceMotion: appearance.reduceMotion,
      })
      .then(replace)
      .catch(() => replace(previous))
  }

  const firstRun =
    filter === 'all' &&
    !searchTerm.trim() &&
    !library.isPending &&
    !library.isError &&
    unfilteredTotal === 0 &&
    !scanning
  const meta = installedOnly
    ? `${installedTotal.toLocaleString()} installed of ${unfilteredTotal.toLocaleString()}`
    : `${total.toLocaleString()} ${total === 1 ? 'game' : 'games'} · ${installedTotal.toLocaleString()} installed`
  const grid = appearance.libraryLayout === 'cover_grid'

  return (
    <section className="sh-library" aria-labelledby="library-title">
      <LibraryToolbar
        search={search}
        onSearch={setSearch}
        sort={sort}
        onSort={(value) => saveView(value, installedOnly)}
        installedOnly={installedOnly}
        onInstalledOnly={(value) => saveView(sort, value)}
        layout={appearance.libraryLayout}
        onLayout={setLayout}
        onAdd={() => setAdding(true)}
      />
      {adding ? <AddGameWindow onDone={() => setAdding(false)} /> : null}
      <VersionNote shown={filter === 'all' && !searchTerm.trim()} />
      {aurora && filter === 'all' && !searchTerm.trim() && !firstRun ? (
        <ContinueBanner />
      ) : null}
      <header className="sh-library__head">
        <h1 id="library-title">{title}</h1>
        {firstPage && !firstRun ? (
          <span className="sh-library__meta">{meta}</span>
        ) : null}
        <ArtworkProgress />
      </header>
      <MergeControls
        selected={checked}
        revision={checkedRevision}
        onClear={() => setChecked([])}
      />
      {scanning ? (
        <ScanProgress
          statuses={scanStatuses}
          names={names}
          counts={counts.data}
        />
      ) : null}
      {scanAdded !== null && !scanning ? <ScanDone added={scanAdded} /> : null}
      {problems.length > 0 ? (
        <StoreProblems statuses={problems} names={names} counts={counts.data} />
      ) : null}
      <SaveSuggestions
        shown={filter === 'all' && !searchTerm.trim() && !scanning && total > 0}
      />

      {library.isPending ? (
        <LibrarySkeleton layout={grid ? 'grid' : 'list'} />
      ) : library.isError && items.length === 0 ? (
        <div className="sh-problem-row" role="alert">
          <span className="sh-problem-row__dot" aria-hidden="true" />
          <span>
            <b>The library couldn’t be read.</b> Your games are still on this
            PC. Try again, or restart SHADOW HUB.
          </span>
          <span className="sh-problem-row__actions">
            <Button variant="secondary" onClick={() => void library.refetch()}>
              Try again
            </Button>
          </span>
        </div>
      ) : firstRun ? (
        <FirstRunEmpty />
      ) : total === 0 ? (
        <FilterEmpty
          title={title}
          search={searchTerm}
          installedOnly={installedOnly}
          unfilteredTotal={unfilteredTotal}
          onShowAll={() => saveView(sort, false)}
          onClearSearch={() => {
            setSearch('')
            setSearchTerm('')
            void navigate({
              to: '/library',
              search: filter === 'all' ? {} : { filter },
            })
          }}
        />
      ) : (
        <>
          {library.isRefetchError ? (
            <p className="sh-why" role="status">
              Showing the last loaded games; the latest refresh didn’t finish.
            </p>
          ) : null}
          {filter === 'hidden' ? (
            <HiddenGamesList
              items={items}
              hasNextPage={library.hasNextPage}
              isFetchingNextPage={library.isFetchingNextPage}
              onMore={() => void library.fetchNextPage()}
            />
          ) : (
            <>
              {studio && !grid ? <StudioColumns /> : null}
              <LibraryGrid
                layout={appearance.libraryLayout}
                tileSize={appearance.tileSize}
                landscape={aurora}
                items={items}
                total={total}
                hasNextPage={library.hasNextPage}
                isFetchingNextPage={library.isFetchingNextPage}
                fetchNextPage={() => void library.fetchNextPage()}
                selectedId={selection.game?.id ?? null}
                revealId={selection.back}
                onRevealed={revealed}
                onSelect={(game) => librarySelection.select(game)}
                onOpen={(game) =>
                  void navigate({
                    to: '/game/$gameId',
                    params: { gameId: game.id },
                  })
                }
                checkedIds={checked.map((game) => game.id)}
                onToggleCheck={(game) => {
                  if (checked.length === 0)
                    setCheckedRevision(firstPage?.revision ?? 0)
                  setChecked((current) =>
                    current.some((item) => item.id === game.id)
                      ? current.filter((item) => item.id !== game.id)
                      : [...current, game],
                  )
                }}
                launches={launches.data}
                now={now}
              />
            </>
          )}
        </>
      )}
    </section>
  )
}
