import { useEffect, useMemo, useRef, useState } from 'react'
import { useInfiniteQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useVirtualizer } from '@tanstack/react-virtual'
import { usePrioritizeArt } from '@/features/library/library-data'
import { useLibraryCounts } from '@/features/shell/shell-data'
import { libraryIpc, type LibraryItem } from '@/lib/ipc'
import {
  FAVORITE_HINT,
  SEARCH_HINT,
  jumpIndex,
  quickPlay,
  useTvSettings,
} from './tv-data'
import { TvHints, type TvHint } from './tv-hints'
import { TvCover, TvLandscape } from './tv-tiles'
import './tv.css'

const FILTERS = [
  ['all', 'All'],
  ['installed', 'Installed'],
  ['favorites', 'Favorites'],
  ['completed', 'Completed'],
  ['not_installed', 'Not installed'],
  ['hidden', 'Hidden'],
] as const
type Filter = (typeof FILTERS)[number][0]

/** The filters on screen: Hidden only while any games are hidden. */
function shownFilters(count: (filter: Filter) => number | undefined) {
  return FILTERS.filter(([id]) => id !== 'hidden' || (count('hidden') ?? 0) > 0)
}

const HINTS: TvHint[] = [
  { action: 'confirm', label: 'Details' },
  { action: 'options', label: 'Play' },
  FAVORITE_HINT,
  {
    action: 'previous',
    label: 'Filters',
    buttons: ['leftBumper', 'rightBumper'],
  },
  {
    action: 'pageUp',
    label: 'Jump A–Z',
    buttons: ['leftTrigger', 'rightTrigger'],
  },
  SEARCH_HINT,
  { action: 'back', label: 'Back' },
]

function useGames(filter: Filter) {
  return useInfiniteQuery({
    queryKey: ['library', 'tv-library', filter],
    initialPageParam: 0,
    queryFn: ({ pageParam }) =>
      libraryIpc.page(pageParam, 120, filter, '', {
        sort: 'name',
        installedOnly: false,
      }),
    getNextPageParam: (last, pages) => {
      const loaded = pages.reduce((sum, page) => sum + page.items.length, 0)
      return last.items.length && loaded < last.total ? loaded : undefined
    },
    retry: false,
  })
}

/** TV Library (D6): Portrait grid on Obsidian, Landscape rows on Aurora (its own setting). */
export function TvLibrary() {
  const { libraryStyle } = useTvSettings()
  const counts = useLibraryCounts()
  const c = counts.data
  const count = (filter: Filter) =>
    !c
      ? undefined
      : filter === 'not_installed'
        ? c.all - c.installed
        : filter === 'all'
          ? c.all
          : filter === 'hidden'
            ? (c.hidden ?? 0)
            : c[filter]
  return libraryStyle === 'landscape' ? (
    <LandscapeRows count={count} />
  ) : (
    <PortraitGrid count={count} />
  )
}

function useOpen() {
  const navigate = useNavigate()
  return (game: LibraryItem) =>
    void navigate({ to: '/tv/game/$gameId', params: { gameId: game.id } })
}

function PortraitGrid({
  count,
}: {
  count: (filter: Filter) => number | undefined
}) {
  const [filter, setFilter] = useState<Filter>('all')
  // The last hidden game was shown again: the Hidden tab goes away, back to All.
  const hiddenLeft = count('hidden')
  useEffect(() => {
    if (filter === 'hidden' && hiddenLeft === 0) setFilter('all')
  }, [filter, hiddenLeft])
  const games = useGames(filter)
  const items = useMemo(
    () => games.data?.pages.flatMap((p) => p.items) ?? [],
    [games.data],
  )
  const total = games.data?.pages[0]?.total ?? 0
  const open = useOpen()
  const scroller = useRef<HTMLDivElement>(null)
  const columns = 6
  const rows = Math.ceil(total / columns)
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count: rows,
    getScrollElement: () => scroller.current,
    estimateSize: () => 300,
    overscan: 2,
    initialRect: { width: 1168, height: 520 },
    // The scroller has a fixed size on the 1280 × 720 canvas; fall back to it before layout.
    observeElementRect: (_instance, callback) => {
      const element = scroller.current
      callback({
        width: element?.clientWidth || 1168,
        height: element?.clientHeight || 520,
      })
      if (!element || typeof ResizeObserver === 'undefined') return undefined
      const observer = new ResizeObserver(([entry]) =>
        callback({
          width: entry?.contentRect.width || 1168,
          height: entry?.contentRect.height || 520,
        }),
      )
      observer.observe(element)
      return () => observer.disconnect()
    },
  })
  const virtualRows = virtualizer.getVirtualItems()
  const lastRow = virtualRows.at(-1)?.index ?? 0
  usePrioritizeArt(
    virtualRows.flatMap((row) =>
      items
        .slice(row.index * columns, row.index * columns + columns)
        .map((game) => game.id),
    ),
  )
  useEffect(() => {
    if (
      games.hasNextPage &&
      !games.isFetchingNextPage &&
      lastRow * columns >= items.length - columns * 2
    )
      void games.fetchNextPage()
  }, [games, items.length, lastRow])

  // LT/RT: jump to the next or previous letter, loading more pages until it is found.
  const pendingJump = useRef<{ from: number; step: 1 | -1 } | null>(null)
  const tryJump = () => {
    const jump = pendingJump.current
    if (!jump) return
    const target = jumpIndex(items, jump.from, jump.step)
    if (target === null) {
      if (jump.step === 1 && games.hasNextPage) {
        if (!games.isFetchingNextPage) void games.fetchNextPage()
        return
      }
      pendingJump.current = null
      return
    }
    pendingJump.current = null
    virtualizer.scrollToIndex(Math.floor(target / columns), { align: 'start' })
    requestAnimationFrame(() =>
      document
        .querySelector<HTMLElement>(`[data-game-id="${items[target]!.id}"]`)
        ?.focus({ preventScroll: true }),
    )
  }
  useEffect(() => {
    if (pendingJump.current) tryJump()
  })

  useHandlers({
    tab: (step) => {
      const shown = shownFilters(count)
      const index = shown.findIndex(([id]) => id === filter)
      setFilter(shown[(index + step + shown.length) % shown.length]![0])
    },
    page: (step) => {
      const id = (document.activeElement as HTMLElement | null)?.dataset.gameId
      const from = Math.max(
        0,
        items.findIndex((item) => item.id === id),
      )
      pendingJump.current = { from, step }
      tryJump()
    },
    play: (id) => {
      const game = items.find((item) => item.id === id)
      if (game) void quickPlay(game, () => open(game))
      return !!game
    },
  })

  return (
    <section
      className="tv-screen tv-library tv-library--portrait"
      aria-label="Library"
    >
      <Filters filter={filter} setFilter={setFilter} count={count} />
      {games.isSuccess && total === 0 ? (
        <EmptyFilter filter={filter} />
      ) : (
        <div
          ref={scroller}
          className="tv-library__scroller"
          role="region"
          aria-label="Games"
        >
          <div
            style={{ height: virtualizer.getTotalSize(), position: 'relative' }}
          >
            {virtualRows.map((row) => (
              <div
                key={row.key}
                className="tv-library__row"
                style={{ transform: `translateY(${row.start}px)` }}
              >
                {items
                  .slice(row.index * columns, row.index * columns + columns)
                  .map((game, index) => (
                    <TvCover
                      key={game.id}
                      game={game}
                      first={row.index === 0 && index === 0}
                      onOpen={() => open(game)}
                    />
                  ))}
              </div>
            ))}
          </div>
        </div>
      )}
      <TvHints hints={HINTS} />
    </section>
  )
}

const ROWS: [Filter | 'recent', string][] = [
  ['all', 'All games'],
  ['recent', 'Recently played'],
  ['installed', 'Installed'],
  ['favorites', 'Favorites'],
  ['completed', 'Completed'],
]

function LandscapeRows({
  count,
}: {
  count: (filter: Filter) => number | undefined
}) {
  const [focused, setFocused] = useState<{ row: number; index: number }>({
    row: 0,
    index: 0,
  })
  const rows: [Filter | 'recent', string][] =
    (count('hidden') ?? 0) > 0 ? [...ROWS, ['hidden', 'Hidden games']] : ROWS
  // LB/RB move to the previous or next filter's row.
  useEffect(() => {
    const onTab = (event: Event) => {
      event.preventDefault()
      const step = (event as CustomEvent<1 | -1>).detail
      const next = (focused.row + step + rows.length) % rows.length
      document
        .querySelector<HTMLElement>(`[data-row="${next}"] [data-game-id]`)
        ?.focus()
    }
    window.addEventListener('tv-tab', onTab)
    return () => window.removeEventListener('tv-tab', onTab)
  }, [focused.row, rows.length])
  return (
    <section
      className="tv-screen tv-library tv-library--landscape"
      aria-label="Library"
    >
      <Filters
        filter={
          (rows[focused.row]?.[0] === 'recent'
            ? 'all'
            : rows[focused.row]?.[0]) as Filter
        }
        count={count}
        setFilter={(filter) => {
          const row = rows.findIndex(([id]) => id === filter)
          document
            .querySelector<HTMLElement>(`[data-row="${row}"] [data-game-id]`)
            ?.focus()
        }}
      />
      <div className="tv-library__rows">
        {rows.map(([filter, label], row) => (
          <LandscapeRow
            key={filter}
            filter={filter}
            label={label}
            row={row}
            first={row === 0}
            onFocusIndex={(index) => setFocused({ row, index })}
            position={focused.row === row ? focused.index : null}
          />
        ))}
      </div>
      <TvHints hints={HINTS} />
    </section>
  )
}

function LandscapeRow({
  filter,
  label,
  row,
  first,
  onFocusIndex,
  position,
}: {
  filter: Filter | 'recent'
  label: string
  row: number
  first: boolean
  onFocusIndex: (index: number) => void
  position: number | null
}) {
  const games = useInfiniteQuery({
    queryKey: ['library', 'tv-row', filter],
    initialPageParam: 0,
    queryFn: ({ pageParam }) =>
      libraryIpc.page(pageParam, 60, filter, '', {
        sort: filter === 'recent' ? 'recent' : 'name',
        installedOnly: false,
      }),
    getNextPageParam: (last, pages) => {
      const loaded = pages.reduce((sum, page) => sum + page.items.length, 0)
      return last.items.length && loaded < last.total ? loaded : undefined
    },
    retry: false,
  })
  const items = useMemo(
    () => games.data?.pages.flatMap((p) => p.items) ?? [],
    [games.data],
  )
  const total = games.data?.pages[0]?.total ?? 0
  const open = useOpen()
  const container = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const element = container.current
    if (!element) return
    const page = (event: Event) => {
      const id = (document.activeElement as HTMLElement | null)?.dataset.gameId
      const from = items.findIndex((item) => item.id === id)
      if (from < 0 || filter === 'recent') return
      event.preventDefault()
      const target = jumpIndex(
        items,
        from,
        (event as CustomEvent<1 | -1>).detail,
      )
      if (target !== null)
        element
          .querySelector<HTMLElement>(`[data-game-id="${items[target]!.id}"]`)
          ?.focus()
      else if (games.hasNextPage) void games.fetchNextPage()
    }
    element.addEventListener('tv-page', page)
    return () => element.removeEventListener('tv-page', page)
  }, [filter, games, items])

  if (!items.length && games.isSuccess) return null
  return (
    <div
      className="tv-row tv-library__landscape-row"
      data-row={row}
      ref={container}
    >
      <div className="tv-row__head">
        <span className="tv-row__label">{label}</span>
        {position !== null && total ? (
          <span className="tv-row__count">
            {position + 1} / {total.toLocaleString()}
          </span>
        ) : null}
      </div>
      <div className="tv-row__items">
        {items.map((game, index) => (
          <TvLandscape
            key={game.id}
            game={game}
            first={first && index === 0}
            onFocusGame={() => {
              onFocusIndex(index)
              if (
                index > items.length - 8 &&
                games.hasNextPage &&
                !games.isFetchingNextPage
              )
                void games.fetchNextPage()
            }}
            onOpen={() => open(game)}
          />
        ))}
      </div>
    </div>
  )
}

function Filters({
  filter,
  setFilter,
  count,
}: {
  filter: Filter
  setFilter: (filter: Filter) => void
  count: (filter: Filter) => number | undefined
}) {
  return (
    <div className="tv-filters" role="tablist" aria-label="Filters">
      <span className="tv-filters__bumper" aria-hidden="true">
        ‹
      </span>
      {shownFilters(count).map(([id, label]) => (
        <button
          key={id}
          type="button"
          role="tab"
          tabIndex={-1}
          aria-selected={id === filter}
          className="tv-filter"
          onClick={() => setFilter(id)}
        >
          {label}
          {count(id) !== undefined ? (
            <span className="tv-filter__count">
              {count(id)!.toLocaleString()}
            </span>
          ) : null}
        </button>
      ))}
      <span className="tv-filters__bumper" aria-hidden="true">
        ›
      </span>
    </div>
  )
}

function EmptyFilter({ filter }: { filter: Filter }) {
  const label = FILTERS.find(([id]) => id === filter)![1]
  return (
    <div className="tv-empty" data-focus-default tabIndex={0}>
      <span className="tv-empty__icon" aria-hidden="true">
        ▦
      </span>
      <h1>{filter === 'all' ? 'No games yet' : `Nothing in ${label}`}</h1>
      <p>
        {filter === 'all'
          ? 'Add games on the desktop: “Scan this PC” in the library finds them.'
          : 'Press LB or RB for another list.'}
      </p>
    </div>
  )
}

/** LB/RB (tv-tab), LT/RT (tv-page) and X (play) for the grid. */
function useHandlers({
  tab,
  page,
  play,
}: {
  tab: (step: 1 | -1) => void
  page: (step: 1 | -1) => void
  play: (id: string | undefined) => boolean
}) {
  useEffect(() => {
    const onTab = (event: Event) => {
      event.preventDefault()
      tab((event as CustomEvent<1 | -1>).detail)
    }
    const onPage = (event: Event) => {
      event.preventDefault()
      page((event as CustomEvent<1 | -1>).detail)
    }
    const onAction = (event: Event) => {
      if ((event as CustomEvent).detail !== 'options') return
      if (play((document.activeElement as HTMLElement | null)?.dataset.gameId))
        event.preventDefault()
    }
    window.addEventListener('tv-tab', onTab)
    window.addEventListener('tv-page', onPage)
    window.addEventListener('tv-action', onAction)
    return () => {
      window.removeEventListener('tv-tab', onTab)
      window.removeEventListener('tv-page', onPage)
      window.removeEventListener('tv-action', onAction)
    }
  })
}
