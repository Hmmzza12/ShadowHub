import { useEffect, useRef, useState } from 'react'
import { fanIntoGrid, rememberStack } from '@/features/motion/pack-3'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { isInstalled, storeLabel } from '@/components/library/game-text'
import { useAppearance } from '@/features/appearance/appearance-context'
import { useCollections, useLibraryCounts } from '@/features/shell/shell-data'
import {
  collectionsIpc,
  COLLECTIONS_QUERY_KEY,
  LIBRARY_COUNTS_QUERY_KEY,
} from '@/lib/collections-ipc'
import { libraryIpc, type LibraryItem } from '@/lib/ipc'
import { ArtFallback } from '@/components/library/game-art'
import { CachedArtwork } from '@/features/library/cached-artwork'
import { tvFocus } from './tv-focus'
import {
  FAVORITE_HINT,
  PAGES_HINT,
  SEARCH_HINT,
  useFocusWithin,
} from './tv-data'
import { TvHints } from './tv-hints'
import { TvKeyboard } from './tv-keyboard'
import { TvCover } from './tv-tiles'
import './tv.css'

const FAVORITES = 'favorites'

/** D4 collections: Obsidian a list beside the open collection; Aurora a carousel of cover stacks. */
export function TvCollections() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const search = useSearch({ strict: false }) as { open?: string }
  const { appearance } = useAppearance()
  const aurora = appearance.resolvedThemeId === 'aurora'
  const collections = useCollections()
  const counts = useLibraryCounts()
  const lists = [
    { id: FAVORITES, name: 'Favorites', count: counts.data?.favorites ?? 0 },
    ...(collections.data ?? []).map((c) => ({
      id: c.id,
      name: c.name,
      count: c.gameCount,
    })),
  ]
  const [open, setOpen] = useState(search.open ?? FAVORITES)
  const [naming, setNaming] = useState<null | {
    mode: 'new' | 'rename'
    value: string
  }>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)
  // The list item to focus once the list is back (after naming, deleting or cancelling).
  const refocus = useRef<string | null>(null)
  const onGame = useFocusWithin('.tv-collections__games')
  const current = lists.find((list) => list.id === open) ?? lists[0]!
  const games = useQuery({
    queryKey: ['library', 'tv-collection', current.id],
    queryFn: () =>
      libraryIpc.page(
        0,
        60,
        current.id === FAVORITES ? 'favorites' : `collection:${current.id}`,
        '',
        {
          sort: 'recent',
          installedOnly: false,
        },
      ),
    retry: false,
  })
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: COLLECTIONS_QUERY_KEY })
    void queryClient.invalidateQueries({ queryKey: LIBRARY_COUNTS_QUERY_KEY })
    void queryClient.invalidateQueries({ queryKey: ['library'] })
  }
  const save = useMutation({
    mutationFn: async (name: string) =>
      naming?.mode === 'rename'
        ? collectionsIpc.rename(current.id, name)
        : collectionsIpc.create(name),
    onSuccess: (collection) => {
      setNaming(null)
      setOpen(collection.id)
      refocus.current = collection.id
      refresh()
    },
  })
  const remove = useMutation({
    mutationFn: () => collectionsIpc.remove(current.id),
    onSuccess: () => {
      setConfirmDelete(false)
      setOpen(FAVORITES)
      refocus.current = FAVORITES
      refresh()
    },
  })
  const userList = current.id !== FAVORITES
  const hasCollections = (collections.data?.length ?? 0) > 0

  // D66 (34): a collection that opens fans its stack out into the grid of its games, in order.
  const shownGames = games.data?.items.length ?? 0
  const fanned = useRef<string | null>(null)
  useEffect(() => {
    if (shownGames === 0 || fanned.current === current.id) return
    const first = fanned.current === null
    fanned.current = current.id
    if (first) return
    fanIntoGrid(
      document.querySelectorAll<HTMLElement>(
        '.tv-collections__games .tv-collections__game, .tv-collections__games [data-game-id]',
      ),
    )
  }, [current.id, shownGames])

  // Y renames the open collection (the hint bar says so).
  useEffect(() => {
    const onAction = (event: Event) => {
      if ((event as CustomEvent).detail !== 'favorite' || naming || !userList)
        return
      if (!document.activeElement?.closest('[data-collection-id]')) return
      event.preventDefault()
      setNaming({ mode: 'rename', value: current.name })
    }
    window.addEventListener('tv-action', onAction)
    return () => window.removeEventListener('tv-action', onAction)
  })

  useEffect(() => {
    if (!refocus.current || naming) return
    const target = document.querySelector<HTMLElement>(
      `[data-collection-id="${CSS.escape(refocus.current)}"]`,
    )
    if (!target) return
    target.focus()
    refocus.current = null
  })

  // B leaves the keyboard or the delete question first, then the screen.
  useEffect(() => {
    const onBack = (event: Event) => {
      if (naming) {
        event.preventDefault()
        setNaming(null)
        refocus.current = current.id
      } else if (confirmDelete) {
        event.preventDefault()
        setConfirmDelete(false)
        refocus.current = current.id
      }
    }
    window.addEventListener('tv-back', onBack)
    return () => window.removeEventListener('tv-back', onBack)
  })

  if (naming)
    return (
      <section
        className="tv-screen tv-naming"
        aria-label={
          naming.mode === 'new' ? 'New collection' : 'Rename collection'
        }
      >
        <div className="tv-naming__title">
          {naming.mode === 'new'
            ? 'New collection'
            : `Rename “${current.name}”`}
        </div>
        {save.isError ? (
          <p className="tv-sheet__warning" role="alert">
            {typeof (save.error as unknown) === 'string'
              ? String(save.error)
              : 'That name can’t be used.'}
          </p>
        ) : null}
        <TvKeyboard
          label="Collection name"
          value={naming.value}
          onChange={(value) => setNaming({ ...naming, value })}
          onDone={() => naming.value.trim() && save.mutate(naming.value.trim())}
        />
        <TvHints
          hints={[
            { action: 'confirm', label: 'Type' },
            { action: 'options', label: 'Delete' },
            { action: 'favorite', label: 'Space' },
            { action: 'back', label: 'Back' },
          ]}
        />
      </section>
    )

  if (!hasCollections && counts.data && counts.data.favorites === 0)
    return (
      <section className="tv-screen" aria-label="Collections">
        <div className="tv-empty">
          <span className="tv-empty__icon" aria-hidden="true">
            ▤
          </span>
          <h1>No collections yet</h1>
          <p>Press Y on any game to start one.</p>
          <button
            type="button"
            className="tv-button"
            data-focus-default
            onClick={() => setNaming({ mode: 'new', value: '' })}
          >
            + New collection
          </button>
        </div>
        <TvHints
          hints={[
            { action: 'confirm', label: 'Select' },
            { action: 'back', label: 'Back' },
          ]}
        />
      </section>
    )

  const gamesList = games.data?.items ?? []
  return (
    <section
      className={
        aurora
          ? 'tv-screen tv-collections tv-collections--carousel'
          : 'tv-screen tv-collections'
      }
      aria-label="Collections"
    >
      {aurora ? (
        <div className="tv-collections__title">
          <div>
            <div className="tv-collections__heading">Collections</div>
            <div className="tv-collections__sub">
              {collections.data?.length ?? 0}{' '}
              {collections.data?.length === 1 ? 'collection' : 'collections'} ·
              add games from a game’s ≡ menu
            </div>
          </div>
          <div className="tv-collections__actions">
            {userList ? (
              <>
                <button
                  type="button"
                  className="tv-button tv-button--small"
                  onClick={() =>
                    setNaming({ mode: 'rename', value: current.name })
                  }
                >
                  Rename
                </button>
                <button
                  type="button"
                  className="tv-button tv-button--small"
                  onClick={() => setConfirmDelete(true)}
                >
                  Delete collection…
                </button>
              </>
            ) : null}
            <button
              type="button"
              className="tv-button tv-button--small"
              onClick={() => setNaming({ mode: 'new', value: '' })}
            >
              + New collection
            </button>
          </div>
        </div>
      ) : null}
      <div
        className="tv-collections__lists"
        role="list"
        aria-label="Your collections"
      >
        {aurora ? null : (
          <div className="tv-menu-group__label">YOUR COLLECTIONS</div>
        )}
        {lists.map((list, index) => (
          <button
            key={list.id}
            type="button"
            role="listitem"
            className="tv-collection"
            aria-current={list.id === current.id ? 'true' : undefined}
            data-focus-default={index === 0 || undefined}
            data-collection-id={list.id}
            onFocus={(event) => {
              rememberStack(event.currentTarget)
              setOpen(list.id)
            }}
            onClick={() =>
              document
                .querySelector<HTMLElement>(
                  '.tv-collections__games [data-game-id]',
                )
                ?.focus()
            }
          >
            {aurora ? (
              <CoverStack
                filter={
                  list.id === FAVORITES ? 'favorites' : `collection:${list.id}`
                }
              />
            ) : null}
            <span className="tv-collection__name">{list.name}</span>
            <span className="tv-collection__count">
              {aurora
                ? `${list.count} ${list.count === 1 ? 'game' : 'games'}`
                : list.count}
            </span>
          </button>
        ))}
        {aurora ? null : (
          <button
            type="button"
            className="tv-collection tv-collection--new"
            onClick={() => setNaming({ mode: 'new', value: '' })}
          >
            + New collection
          </button>
        )}
      </div>
      <div className="tv-collections__open">
        <div className="tv-collections__head">
          <span className="tv-row__label">
            {aurora ? `In “${current.name}”` : current.name}
          </span>
          <span className="tv-row__count">
            {current.count} {current.count === 1 ? 'game' : 'games'} · recently
            played first
          </span>
        </div>
        <div className="tv-collections__games">
          {gamesList.length && aurora ? (
            gamesList.slice(0, 12).map((game) => (
              <GameChip
                key={game.id}
                game={game}
                onOpen={() =>
                  void navigate({
                    to: '/tv/game/$gameId',
                    params: { gameId: game.id },
                  })
                }
              />
            ))
          ) : gamesList.length ? (
            gamesList.map((game) => (
              <div key={game.id} className="tv-collections__game">
                <TvCover
                  game={game}
                  caption={false}
                  onOpen={() =>
                    void navigate({
                      to: '/tv/game/$gameId',
                      params: { gameId: game.id },
                    })
                  }
                />
                <div className="tv-search__name">{game.title}</div>
                <div className="tv-search__meta">
                  {storeLabel(game) ?? 'Personal'} ·{' '}
                  {isInstalled(game) ? 'Installed' : 'Not installed'}
                </div>
              </div>
            ))
          ) : (
            <p className="tv-list-empty">
              Nothing here yet. Add games from a game’s ≡ menu.
            </p>
          )}
        </div>
        {userList && !aurora ? (
          <div className="tv-collections__actions">
            <button
              type="button"
              className="tv-button"
              onClick={() => setNaming({ mode: 'rename', value: current.name })}
            >
              Rename
            </button>
            <button
              type="button"
              className="tv-button"
              onClick={() => setConfirmDelete(true)}
            >
              Delete collection…
            </button>
          </div>
        ) : null}
        {confirmDelete ? (
          <div
            className="tv-sheet__warning"
            role="alertdialog"
            aria-label="Delete collection"
          >
            <b>Delete “{current.name}”?</b> The games stay in your library.
            <div className="tv-collections__actions">
              <button
                type="button"
                className="tv-button"
                data-focus-default
                autoFocus
                onClick={() => {
                  setConfirmDelete(false)
                  refocus.current = current.id
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                className="tv-button"
                onClick={() => remove.mutate()}
              >
                Delete collection
              </button>
            </div>
          </div>
        ) : null}
      </div>
      <TvHints
        hints={
          onGame
            ? [
                { action: 'confirm', label: 'Details' },
                FAVORITE_HINT,
                SEARCH_HINT,
                PAGES_HINT,
                { action: 'back', label: 'Back' },
              ]
            : [
                { action: 'confirm', label: 'Open' },
                { action: 'move', label: 'Games' },
                ...(userList
                  ? [{ action: 'favorite' as const, label: 'Edit' }]
                  : []),
                SEARCH_HINT,
                { action: 'back', label: 'Back' },
              ]
        }
      />
    </section>
  )
}

/** Aurora (D4): a collection's first three covers, fanned. */
function CoverStack({ filter }: { filter: string }) {
  const covers = useQuery({
    queryKey: ['library', 'tv-stack', filter],
    queryFn: () =>
      libraryIpc.page(0, 3, filter, '', {
        sort: 'recent',
        installedOnly: false,
      }),
    retry: false,
  })
  const items = covers.data?.items ?? []
  const places = ['front', 'left', 'right'] as const
  return (
    <span className="tv-stack" aria-hidden="true">
      {items.length ? (
        // The front cover is drawn last so it sits on top.
        [1, 2, 0].map((index) =>
          items[index] ? (
            <span
              key={items[index].id}
              className={`tv-stack__cover tv-stack__cover--${places[index]}`}
            >
              <CachedArtwork
                id={items[index].coverId}
                alt=""
                className="tv-stack__image"
                fallback={
                  <ArtFallback
                    title={items[index].title}
                    heroId={items[index].heroId}
                    logoId={items[index].logoId}
                  />
                }
              />
            </span>
          ) : null,
        )
      ) : (
        <span className="tv-stack__cover tv-stack__cover--front tv-stack__cover--empty" />
      )}
    </span>
  )
}

/** Aurora (D4): one game of the open collection, as a chip with its cover. */
function GameChip({ game, onOpen }: { game: LibraryItem; onOpen: () => void }) {
  return (
    <button
      type="button"
      className="tv-game-chip"
      data-game-id={game.id}
      onFocus={() => tvFocus.set(game)}
      onClick={onOpen}
    >
      <span className="tv-game-chip__art" aria-hidden="true">
        <CachedArtwork
          id={game.coverId}
          alt=""
          className="tv-stack__image"
          fallback={
            <ArtFallback
              title={game.title}
              heroId={game.heroId}
              logoId={game.logoId}
            />
          }
        />
      </span>
      {game.title}
      {isInstalled(game) ? null : (
        <span className="tv-game-chip__meta">Not installed</span>
      )}
    </button>
  )
}
