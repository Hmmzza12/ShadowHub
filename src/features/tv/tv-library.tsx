import { Icon } from '@/components/icons'
import { useArtDrift } from '@/features/motion/use-art-drift'
import { useTileReflow } from '@/features/motion/use-tile-reflow'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useInfiniteQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useVirtualizer } from '@tanstack/react-virtual'
import { OtherListHint } from '@/components/controller/action-key'
import { useActionKeys } from '@/components/controller/action-keys'
import { PadKey } from '@/components/controller/pad-key'
import { storeLabel } from '@/components/library/game-text'
import {
  useIsAurora,
  useIsStudio,
} from '@/features/appearance/appearance-context'
import { CachedArtwork } from '@/features/library/cached-artwork'
import { usePrioritizeArt } from '@/features/library/library-data'
import { useLibraryCounts } from '@/features/shell/shell-data'
import { libraryIpc, type LibraryItem } from '@/lib/ipc'
import {
  FAVORITE_HINT,
  PAGES_HINT,
  SEARCH_HINT,
  jumpIndex,
  playedFor,
  quickPlay,
  useArt,
  useTvSettings,
} from './tv-data'
import { TvHints, type TvHint } from './tv-hints'
import { keptList } from './tv-return'
import { TvCover, TvLandscape, TvListRow } from './tv-tiles'
import './tv.css'

const FILTERS = [
  ['all', 'All'],
  ['installed', 'Installed'],
  ['favorites', 'Favorites'],
  ['completed', 'Completed'],
  ['not_installed', 'Not installed'],
  ['unmatched', 'Needs a match'],
  ['hidden', 'Hidden'],
] as const
type Filter = (typeof FILTERS)[number][0]

/** The filters on screen: Hidden and Needs a match only while there are such games. */
function shownFilters(count: (filter: Filter) => number | undefined) {
  return FILTERS.filter(
    ([id]) => (id !== 'hidden' && id !== 'unmatched') || (count(id) ?? 0) > 0,
  )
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
    action: 'jumpUp',
    label: 'Jump A–Z',
    buttons: ['rightStick'],
  },
  PAGES_HINT,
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

/**
 * TV Library (D6): Portrait grid on Obsidian, Landscape on Aurora (its own setting). Landscape in
 * Aurora is the D45 AU4 grid: the focused game's art fills the top, four cards a row.
 */
export function TvLibrary() {
  const { libraryStyle } = useTvSettings()
  const aurora = useIsAurora()
  const studio = useIsStudio()
  const counts = useLibraryCounts()
  const c = counts.data
  const count = (filter: Filter) =>
    !c
      ? undefined
      : filter === 'not_installed'
        ? c.all - c.installed
        : filter === 'all'
          ? c.all
          : filter === 'hidden' || filter === 'unmatched'
            ? (c[filter] ?? 0)
            : c[filter]
  return libraryStyle === 'landscape' ? (
    aurora ? (
      <PortraitGrid count={count} orbit />
    ) : (
      <LandscapeRows count={count} />
    )
  ) : (
    <PortraitGrid count={count} list={studio} />
  )
}

function useOpen() {
  const navigate = useNavigate()
  return (game: LibraryItem) =>
    void navigate({ to: '/tv/game/$gameId', params: { gameId: game.id } })
}

/** AU4 card rows: (1280 - 2 x 56 - 3 x 22) / 4 wide at 16:9, plus the 22 px gap. */
const ORBIT_ROW = 177
/** STV2: a Studio list row, 48 px and a 4 px gap. */
const LIST_ROW = 52
/** A cover grid row before it is measured: the cover, two text lines, and room for the next ring. */
const COVER_ROW = 330

function PortraitGrid({
  count,
  orbit = false,
  list = false,
}: {
  count: (filter: Filter) => number | undefined
  /** D45 AU4: landscape cards four a row under the focused game's art. */
  orbit?: boolean
  /** D56 STV2: Studio's one-game-a-line rows instead of the cover grid. */
  list?: boolean
}) {
  // B from a game's page brings back the list it was opened from.
  const [filter, setFilter] = useState<Filter>(
    () => (keptList() as Filter | undefined) ?? 'all',
  )
  const [focused, setFocused] = useState<LibraryItem | null>(null)
  // The last hidden game was shown again: the Hidden tab goes away, back to All.
  const hiddenLeft = count('hidden')
  const unmatchedLeft = count('unmatched')
  useEffect(() => {
    if (
      (filter === 'hidden' && hiddenLeft === 0) ||
      (filter === 'unmatched' && unmatchedLeft === 0)
    )
      setFilter('all')
  }, [filter, hiddenLeft, unmatchedLeft])
  const games = useGames(filter)
  const items = useMemo(
    () => games.data?.pages.flatMap((p) => p.items) ?? [],
    [games.data],
  )
  const total = games.data?.pages[0]?.total ?? 0
  const open = useOpen()
  const scroller = useRef<HTMLDivElement>(null)
  // D66 (3, 22): when games are hidden or removed (or the order changes) the tiles that stay slide to their new places
  // and the ones that go fold away; another tab is a different list, not a reflow.
  useTileReflow(scroller, items, filter)
  const columns = list ? 1 : orbit ? 4 : 6
  const rows = Math.ceil(total / columns)
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count: rows,
    getScrollElement: () => scroller.current,
    estimateSize: () => (list ? LIST_ROW : orbit ? ORBIT_ROW : COVER_ROW),
    // Layout pixels (the canvas is scaled), and the estimate where nothing is laid out (tests).
    measureElement: (element) =>
      (element as HTMLElement).offsetHeight ||
      (list ? LIST_ROW : orbit ? ORBIT_ROW : COVER_ROW),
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
  }, [columns, games, items.length, lastRow])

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

  const shown =
    focused && items.some((item) => item.id === focused.id)
      ? focused
      : (items[0] ?? null)
  return (
    <section
      className={
        orbit
          ? 'tv-screen tv-library tv-library--orbit'
          : list
            ? 'tv-screen tv-library tv-library--list'
            : 'tv-screen tv-library tv-library--portrait'
      }
      data-tv-view={filter}
      aria-label="Library"
    >
      {orbit && shown ? (
        <OrbitHero
          game={shown}
          label={FILTERS.find(([id]) => id === filter)![1]}
          total={total}
        />
      ) : null}
      <Filters
        filter={filter}
        setFilter={setFilter}
        count={count}
        bumpers={orbit}
      />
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
                // The cover grid measures each row (a long "Played for 19 minutes · 0/43" wraps to a
                // second line), so the next row's focus ring never lands on the line above it.
                ref={orbit || list ? undefined : virtualizer.measureElement}
                data-index={row.index}
                style={{ transform: `translateY(${row.start}px)` }}
              >
                {items
                  .slice(row.index * columns, row.index * columns + columns)
                  .map((game, index) =>
                    orbit ? (
                      <TvLandscape
                        key={game.id}
                        game={game}
                        overlay
                        first={row.index === 0 && index === 0}
                        onFocusGame={setFocused}
                        onOpen={() => open(game)}
                      />
                    ) : list ? (
                      <TvListRow
                        key={game.id}
                        game={game}
                        rank={row.index + 1}
                        first={row.index === 0}
                        onOpen={() => open(game)}
                      />
                    ) : (
                      <TvCover
                        key={game.id}
                        game={game}
                        detail
                        first={row.index === 0 && index === 0}
                        onOpen={() => open(game)}
                      />
                    ),
                  )}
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

/** AU4: the focused game's art behind the top, with the list, its title and its line. */
function OrbitHero({
  game,
  label,
  total,
}: {
  game: LibraryItem
  label: string
  total: number
}) {
  const hero = useArt(game.id, 'hero')
  const backdrop = useRef<HTMLDivElement>(null)
  useArtDrift(backdrop, game.id)
  const achievements = game.achievementTotal
    ? `${Math.round(((game.achievementUnlocked ?? 0) / game.achievementTotal) * 100)}% achievements`
    : null
  const meta = [storeLabel(game), playedFor(game), achievements].filter(Boolean)
  return (
    <>
      <div
        className="tv-backdrop tv-orbit__backdrop"
        aria-hidden="true"
        ref={backdrop}
      >
        {hero ? (
          <CachedArtwork id={hero} alt="" className="tv-backdrop__image" />
        ) : game.coverId ? (
          <CachedArtwork
            id={game.coverId}
            alt=""
            className="tv-backdrop__image tv-orbit__blur"
          />
        ) : null}
      </div>
      <div className="tv-orbit__hero">
        <p className="tv-orbit__eyebrow">
          {label.toUpperCase()} · {total.toLocaleString()}
        </p>
        <h1 className="tv-orbit__title">{game.title}</h1>
        <p className="tv-orbit__meta">{meta.join(' · ')}</p>
      </div>
    </>
  )
}

/** LB and RB as the pad draws them, either side of a pill row (AU4, AU5); arrows without a pad. */
export function Bumper({ side }: { side: 'left' | 'right' }) {
  const { pad, model, roleOf } = useActionKeys()
  const role = roleOf(side === 'left' ? 'previous' : 'next')
  return pad && role ? (
    <PadKey model={model} button={role} />
  ) : (
    <span className="tv-filters__bumper" aria-hidden="true">
      {side === 'left' ? '‹' : '›'}
    </span>
  )
}

function Filters({
  filter,
  setFilter,
  count,
  bumpers = false,
}: {
  filter: Filter
  setFilter: (filter: Filter) => void
  count: (filter: Filter) => number | undefined
  bumpers?: boolean
}) {
  return (
    <div className="tv-filters" role="tablist" aria-label="Filters">
      {bumpers ? (
        <Bumper side="left" />
      ) : (
        <span className="tv-filters__bumper" aria-hidden="true">
          ‹
        </span>
      )}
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
      {bumpers ? (
        <Bumper side="right" />
      ) : (
        <span className="tv-filters__bumper" aria-hidden="true">
          ›
        </span>
      )}
    </div>
  )
}

function EmptyFilter({ filter }: { filter: Filter }) {
  const label = FILTERS.find(([id]) => id === filter)![1]
  return (
    <div className="tv-empty" data-focus-default tabIndex={0}>
      <span className="tv-empty__icon" aria-hidden="true">
        <Icon name="grid" size={48} />
      </span>
      <h1>{filter === 'all' ? 'No games yet' : `Nothing in ${label}`}</h1>
      <p>
        {filter === 'all' ? (
          'Add games on the desktop: “Scan this PC” in the library finds them.'
        ) : (
          <OtherListHint />
        )}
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
