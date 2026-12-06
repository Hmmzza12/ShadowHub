import { useEffect, useState } from 'react'
import { ArtFallback } from '@/components/library/game-art'
import { useIsAurora } from '@/features/appearance/appearance-context'
import { CachedArtwork } from '@/features/library/cached-artwork'
import {
  STORE_LISTS,
  useStoreList,
  useWishlist,
  useWishlistActions,
} from '@/features/store/store-data'
import { Price, StoreStatus } from '@/features/store/store-page'
import {
  formatPrice,
  formatWas,
  storeIpc,
  type StoreItem,
  type WishlistEntry,
} from '@/lib/store-ipc'
import { FAVORITE_HINT } from './tv-data'
import { TvHints, type TvHint } from './tv-hints'
import './tv.css'
import './tv-store.css'

/** Handles the pad's "tv-tab" (LB/RB), and the actions the screen uses; returns true when handled. */
function useTvEvents(handlers: {
  tab?: (step: 1 | -1) => void
  action?: (action: string, focusedKey: string | undefined) => boolean
}) {
  useEffect(() => {
    const onTab = (event: Event) => {
      if (!handlers.tab) return
      event.preventDefault()
      handlers.tab((event as CustomEvent<1 | -1>).detail)
    }
    const onAction = (event: Event) => {
      const focused = document.activeElement as HTMLElement | null
      const key =
        focused?.closest<HTMLElement>('[data-store-key]')?.dataset.storeKey
      if (handlers.action?.((event as CustomEvent).detail, key))
        event.preventDefault()
    }
    window.addEventListener('tv-tab', onTab)
    window.addEventListener('tv-action', onAction)
    return () => {
      window.removeEventListener('tv-tab', onTab)
      window.removeEventListener('tv-action', onAction)
    }
  })
}

const STORE_HINTS: TvHint[] = [
  { action: 'confirm', label: 'View in store' },
  { ...FAVORITE_HINT, label: 'Wishlist' },
  {
    action: 'previous',
    label: 'Lists',
    buttons: ['leftBumper', 'rightBumper'],
  },
  { action: 'back', label: 'Back' },
]

/** TV Store (ST1/ST3): Steam's lists as a grid; A opens the store's page, Y adds to the wishlist. */
export function TvStore() {
  const aurora = useIsAurora()
  const [list, setList] = useState<(typeof STORE_LISTS)[number][0]>('popular')
  const store = useStoreList(list)
  const { add, removeItem } = useWishlistActions()
  const items = store.data?.items ?? []
  useTvEvents({
    tab: (step) => {
      const index = STORE_LISTS.findIndex(([id]) => id === list)
      setList(
        STORE_LISTS[
          (index + step + STORE_LISTS.length) % STORE_LISTS.length
        ]![0],
      )
    },
    action: (action, key) => {
      const item = items.find((entry) => entry.externalId === key)
      if (!item || action !== 'favorite' || item.libraryGameId) return false
      if (item.wishlistId) removeItem.mutate(item)
      else add.mutate(item)
      return true
    },
  })
  return (
    <section
      className={
        aurora ? 'tv-screen tv-store tv-store--landscape' : 'tv-screen tv-store'
      }
      aria-label="Store"
    >
      <div className="tv-filters" role="tablist" aria-label="Lists">
        {STORE_LISTS.map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={list === id}
            className="tv-filter"
            tabIndex={-1}
            onClick={() => setList(id)}
          >
            {label}
          </button>
        ))}
      </div>
      {store.data?.offline ? (
        <p className="tv-store__note" role="status">
          Steam can’t be reached right now.
          {items.length ? ' Showing the last list.' : ''}
        </p>
      ) : null}
      {store.isPending ? (
        <p className="tv-store__note" role="status">
          Loading the store…
        </p>
      ) : null}
      {store.isSuccess && !items.length && !store.data.offline ? (
        <p className="tv-store__note">
          Nothing to show in this list right now.
        </p>
      ) : null}
      <div className="tv-store__grid" role="region" aria-label="Games">
        {items.map((item, index) => (
          <StoreTile
            key={item.externalId}
            item={item}
            landscape={aurora}
            first={index === 0}
          />
        ))}
      </div>
      <TvHints hints={STORE_HINTS} />
    </section>
  )
}

function StoreTile({
  item,
  landscape,
  first,
}: {
  item: StoreItem
  landscape: boolean
  first: boolean
}) {
  return (
    <button
      type="button"
      className="tv-store-tile"
      data-store-key={item.externalId}
      data-focus-default={first || undefined}
      aria-label={`${item.title}. View in store`}
      onClick={() => void storeIpc.open('steam', item.externalId, item.title)}
    >
      <span
        className="tv-store-tile__art"
        data-landscape={landscape || undefined}
      >
        <CachedArtwork
          preview={landscape ? item.headerUrl : item.coverUrl}
          alt=""
          className="tv-cover__image"
          fallback={<ArtFallback title={item.title} />}
        />
        {item.wishlistId ? (
          <span className="tv-store-tile__heart" aria-label="On your wishlist">
            ♥
          </span>
        ) : null}
      </span>
      <span className="tv-store-tile__title">{item.title}</span>
      <span className="tv-store-tile__meta">
        <StoreStatus item={item} />
      </span>
    </button>
  )
}

type Sort = 'recent' | 'name' | 'price'
const SORTS: [Sort, string][] = [
  ['recent', 'Recently added'],
  ['name', 'A to Z'],
  ['price', 'Lowest price'],
]
const WISHLIST_HINTS: TvHint[] = [
  { action: 'confirm', label: 'View in store' },
  { action: 'options', label: 'Sort' },
  { ...FAVORITE_HINT, label: 'Remove' },
  { action: 'back', label: 'Back' },
]

function sortEntries(entries: WishlistEntry[], sort: Sort) {
  const list = [...entries]
  if (sort === 'name') list.sort((a, b) => a.title.localeCompare(b.title))
  else if (sort === 'price')
    list.sort(
      (a, b) =>
        (a.price?.current ?? Infinity) - (b.price?.current ?? Infinity) ||
        a.title.localeCompare(b.title),
    )
  else list.sort((a, b) => b.addedAt - a.addedAt)
  return list
}

/** TV Wishlist (ST2/ST4): big rows with price and sale; Y removes (with Undo), X changes the sort. */
export function TvWishlist() {
  const wishlist = useWishlist()
  const { remove } = useWishlistActions()
  const [sort, setSort] = useState<Sort>('recent')
  const entries = sortEntries(wishlist.data?.entries ?? [], sort)
  useTvEvents({
    action: (action, key) => {
      if (action === 'options') {
        setSort((current) => {
          const index = SORTS.findIndex(([id]) => id === current)
          return SORTS[(index + 1) % SORTS.length]![0]
        })
        return true
      }
      const entry = entries.find((candidate) => candidate.id === key)
      if (action !== 'favorite' || !entry) return false
      remove.mutate(entry)
      return true
    },
  })
  return (
    <section className="tv-screen tv-wishlist" aria-label="Wishlist">
      <header className="tv-wishlist__head">
        <h1>Wishlist</h1>
        <span className="tv-wishlist__sort">
          Sort · {SORTS.find(([id]) => id === sort)![1]}
        </span>
      </header>
      {wishlist.data?.offline ? (
        <p className="tv-store__note" role="status">
          Prices can’t be updated right now.
        </p>
      ) : null}
      {wishlist.isSuccess && !entries.length ? (
        <p className="tv-store__note">
          Your wishlist is empty. Press Y on a game in the Store to keep it
          here.
        </p>
      ) : null}
      <ul className="tv-wishlist__list" aria-label="Games">
        {entries.map((entry, index) => (
          <li key={entry.id}>
            <button
              type="button"
              className="tv-wishlist__row"
              data-store-key={entry.id}
              data-focus-default={index === 0 || undefined}
              aria-label={`${entry.title}. View in store`}
              onClick={() =>
                void storeIpc.open('steam', entry.externalId, entry.title)
              }
            >
              <span className="tv-wishlist__title">{entry.title}</span>
              <span className="tv-wishlist__price">
                {entry.price ? (
                  <>
                    {entry.price.discountPercent > 0 ? (
                      <>
                        <b className="tv-wishlist__sale">
                          −{entry.price.discountPercent}%
                        </b>
                        <s>{formatWas(entry.price)}</s>
                      </>
                    ) : null}
                    <strong>{formatPrice(entry.price)}</strong>
                  </>
                ) : (
                  <Price item={{ price: null, comingSoon: false }} />
                )}
              </span>
              <span className="tv-wishlist__where">
                {entry.kind === 'wanted' ? 'Wanted' : 'Steam'}
              </span>
            </button>
          </li>
        ))}
      </ul>
      <TvHints hints={WISHLIST_HINTS} />
    </section>
  )
}
