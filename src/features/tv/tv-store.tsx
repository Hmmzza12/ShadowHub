import { Icon } from '@/components/icons'
import { flyHeartOver } from '@/features/motion/pack-1'
import { playSound } from '@/features/sound/engine'
import { useEffect, useRef, useState } from 'react'
import {
  useIsAurora,
  useIsStudio,
} from '@/features/appearance/appearance-context'
import {
  STORE_LISTS,
  useStoreList,
  useStoreSearch,
  useWishlist,
  useWishlistActions,
} from '@/features/store/store-data'
import { openOnStore } from '@/features/store/store-open'
import { Price } from '@/features/store/store-page'
import { formatPrice, formatWas, type WishlistEntry } from '@/lib/store-ipc'
import {
  FAVORITE_HINT,
  PAGES_HINT,
  SEARCH_HINT,
  useFocusWithin,
} from './tv-data'
import { TvHints, type TvHint } from './tv-hints'
import { StoreTile } from './tv-store-tile'
import { TvStoreSearch } from './tv-store-search'
import {
  StudioStoreDetail,
  StudioStoreRow,
  StudioWishDetail,
  StudioWishRow,
} from './tv-store-studio'
import './tv.css'
import './tv-store.css'

/** Handles the pad's "tv-tab" (LB/RB), and the actions the screen uses; returns true when handled. */
function useTvEvents(handlers: {
  tab?: (step: 1 | -1) => void
  action?: (action: string, focusedKey: string | undefined) => boolean
  /** B: return true to keep the screen where it is (something on it closed instead). */
  back?: () => boolean
}) {
  useEffect(() => {
    const onTab = (event: Event) => {
      if (!handlers.tab) return
      event.preventDefault()
      handlers.tab((event as CustomEvent<1 | -1>).detail)
    }
    const onBack = (event: Event) => {
      if (handlers.back?.()) event.preventDefault()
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
    window.addEventListener('tv-back', onBack)
    return () => {
      window.removeEventListener('tv-tab', onTab)
      window.removeEventListener('tv-action', onAction)
      window.removeEventListener('tv-back', onBack)
    }
  })
}

const SEARCH_KEYBOARD_HINTS: TvHint[] = [
  { action: 'confirm', label: 'Type' },
  { action: 'options', label: 'Delete' },
  { action: 'favorite', label: 'Space' },
  { action: 'next', label: 'Results', buttons: ['rightBumper'] },
  { action: 'back', label: 'Close search' },
]
const SEARCH_RESULT_HINTS: TvHint[] = [
  { action: 'confirm', label: 'View in store' },
  { ...FAVORITE_HINT, label: 'Wishlist' },
  { action: 'previous', label: 'Keyboard', buttons: ['leftBumper'] },
  { action: 'back', label: 'Close search' },
]
const STORE_HINTS: TvHint[] = [
  { action: 'confirm', label: 'View in store' },
  { ...FAVORITE_HINT, label: 'Wishlist' },
  SEARCH_HINT,
  {
    action: 'previous',
    label: 'Lists',
    buttons: ['leftBumper', 'rightBumper'],
  },
  PAGES_HINT,
  { action: 'back', label: 'Back' },
]

/** D90: a heart flies from the game's art to the Wishlist tab (a game that is not on screen just adds). */
function wishlisted(key: string) {
  const art = document.querySelector(
    `[data-store-key="${CSS.escape(key)}"] .tv-store-tile__art, [data-store-key="${CSS.escape(key)}"] .tv-srow__art`,
  )
  const tab = document.querySelector<HTMLElement>(
    'nav[aria-label="TV"] a[href$="/tv/wishlist"]',
  )
  void flyHeartOver(art, tab, () => {})
}

/** TV Store (ST1/ST3): Steam's lists as a grid; A opens the store's page, Y adds to the wishlist. */
export function TvStore() {
  const aurora = useIsAurora()
  const studio = useIsStudio()
  const [focusedKey, setFocusedKey] = useState<string | null>(null)
  const [list, setList] = useState<(typeof STORE_LISTS)[number][0]>('popular')
  const store = useStoreList(list)
  const { add, removeItem } = useWishlistActions()
  const [searching, setSearching] = useState(false)
  const [term, setTerm] = useState('')
  const search = useStoreSearch(term)
  const opener = useRef<HTMLElement | null>(null)
  const onKeyboard = useFocusWithin('.tv-kb')
  const listed = store.data?.items ?? []
  const found = search.query.data?.items ?? []
  // Y and A act on whatever Store cards are showing: the list, or the search's results.
  const items = searching ? found : listed
  const open = () => {
    opener.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null
    setSearching(true)
  }
  const close = () => {
    setSearching(false)
    setTerm('')
    if (opener.current?.isConnected) opener.current.focus()
  }
  // The keyboard takes focus when the search opens.
  useEffect(() => {
    if (!searching) return
    const frame = requestAnimationFrame(() =>
      document
        .querySelector<HTMLElement>('.tv-store-search [data-focus-default]')
        ?.focus(),
    )
    return () => cancelAnimationFrame(frame)
  }, [searching])
  useTvEvents({
    tab: (step) => {
      if (searching) {
        const target =
          step === 1
            ? document.querySelector<HTMLElement>(
                '.tv-store-search [data-store-key]',
              )
            : document.querySelector<HTMLElement>(
                '.tv-store-search .tv-kb [data-focus-default]',
              )
        target?.focus()
        return
      }
      const index = STORE_LISTS.findIndex(([id]) => id === list)
      setList(
        STORE_LISTS[
          (index + step + STORE_LISTS.length) % STORE_LISTS.length
        ]![0],
      )
    },
    action: (action, key) => {
      // View / Share / Create, the top Search button and the quick menu's Search: this screen's own
      // search, over Steam's store (the other tabs search the library).
      if (action === 'search') {
        if (!searching) open()
        return true
      }
      const item = items.find((entry) => entry.externalId === key)
      // The wishlist keeps Steam games only: Y does nothing on an Epic game.
      if (
        !item ||
        action !== 'favorite' ||
        item.libraryGameId ||
        item.storeId !== 'steam'
      )
        return false
      if (item.wishlistId) removeItem.mutate(item)
      else {
        playSound('wishlist')
        wishlisted(item.externalId)
        add.mutate(item)
      }
      return true
    },
    back: () => {
      if (!searching) return false
      close()
      return true
    },
  })
  // The game the pad is on: the detail pane and the hints follow it.
  const focused =
    listed.find((entry) => focusedKey === `${list}|${entry.externalId}`) ??
    listed[0]
  const hints: TvHint[] = searching
    ? onKeyboard
      ? SEARCH_KEYBOARD_HINTS
      : SEARCH_RESULT_HINTS
    : STORE_HINTS.flatMap((hint) => {
        if (hint.action === 'confirm')
          return [
            {
              ...hint,
              label: studio
                ? focused?.storeId === 'epic'
                  ? 'Open in Epic'
                  : 'Store page'
                : hint.label,
            },
          ]
        // The wishlist keeps Steam games only.
        if (hint.action === 'favorite' && focused?.storeId === 'epic') return []
        return [hint]
      })
  return (
    <section
      className={[
        'tv-screen tv-store',
        searching ? 'tv-store--searching' : '',
        studio ? 'tv-store--studio' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      aria-label="Store"
      onFocus={(event) => {
        const key = (event.target as HTMLElement).closest<HTMLElement>(
          '[data-store-key]',
        )?.dataset.storeKey
        if (key) setFocusedKey(`${list}|${key}`)
      }}
    >
      {searching ? (
        <TvStoreSearch
          term={term}
          onTerm={setTerm}
          active={search.active}
          pending={search.query.isPending}
          failed={search.query.isError}
          items={found}
          card={aurora}
        />
      ) : null}
      <div
        className="tv-filters"
        role="tablist"
        aria-label="Lists"
        inert={searching}
      >
        {studio ? (
          <span className="tv-filters__bumper" aria-hidden="true">
            LB
          </span>
        ) : null}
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
        {studio ? (
          <span className="tv-filters__bumper" aria-hidden="true">
            RB
          </span>
        ) : null}
      </div>
      {studio ? (
        <p className="tv-studio-eyebrow">Store · Steam and Epic</p>
      ) : null}
      {store.data?.offline ? (
        <p className="tv-store__note" role="status">
          This list isn’t available right now.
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
          {list === 'free'
            ? 'No games are free to keep right now.'
            : 'Nothing to show in this list right now.'}
        </p>
      ) : null}
      {studio ? (
        <div className="tv-sstore" inert={searching}>
          <div className="tv-sstore__list" role="region" aria-label="Games">
            {listed.map((item, index) => (
              <StudioStoreRow
                key={item.externalId}
                item={item}
                index={index}
                first={index === 0 && !searching}
              />
            ))}
          </div>
          <StudioStoreDetail
            item={focused}
            onAdd={() => {
              if (!focused) return
              playSound('wishlist')
              wishlisted(focused.externalId)
              add.mutate(focused)
            }}
            onRemove={() => focused && removeItem.mutate(focused)}
          />
        </div>
      ) : (
        <div
          className="tv-store__grid"
          role="region"
          aria-label="Games"
          inert={searching}
        >
          {listed.map((item, index) => (
            <StoreTile
              key={item.externalId}
              item={item}
              first={index === 0 && !searching}
            />
          ))}
        </div>
      )}
      <TvHints hints={hints} />
    </section>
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
  PAGES_HINT,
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
  const studio = useIsStudio()
  const [focusedKey, setFocusedKey] = useState<string | null>(null)
  const [sort, setSort] = useState<Sort>('recent')
  const entries = sortEntries(wishlist.data?.entries ?? [], sort)
  const focused = entries.find((entry) => entry.id === focusedKey) ?? entries[0]
  const onSale = entries.filter(
    (entry) => (entry.price?.discountPercent ?? 0) > 0,
  ).length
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
    <section
      className={
        studio
          ? 'tv-screen tv-wishlist tv-wishlist--studio'
          : 'tv-screen tv-wishlist'
      }
      aria-label="Wishlist"
      onFocus={(event) => {
        const key = (event.target as HTMLElement).closest<HTMLElement>(
          '[data-store-key]',
        )?.dataset.storeKey
        if (key) setFocusedKey(key)
      }}
    >
      <header className="tv-wishlist__head">
        <h1>
          Wishlist
          {studio ? (
            <span className="tv-wishlist__count">
              {entries.length} {entries.length === 1 ? 'game' : 'games'}
              {onSale ? ` · ${onSale} on sale` : ''}
            </span>
          ) : null}
        </h1>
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
        <div className="tv-empty" data-focus-default tabIndex={0}>
          <span className="tv-empty__icon" aria-hidden="true">
            <Icon name="heart" size={48} />
          </span>
          <h1>Your wishlist is empty</h1>
          <p>Press Y on a game in the Store to keep it here.</p>
        </div>
      ) : null}
      {studio ? (
        <div className="tv-sstore">
          <ul className="tv-sstore__list" aria-label="Games">
            {entries.map((entry, index) => (
              <li key={entry.id}>
                <StudioWishRow entry={entry} index={index} />
              </li>
            ))}
          </ul>
          <StudioWishDetail entry={focused} />
        </div>
      ) : null}
      <ul
        className="tv-wishlist__list"
        aria-label="Games"
        hidden={studio || undefined}
      >
        {(studio ? [] : entries).map((entry, index) => (
          <li key={entry.id}>
            <button
              type="button"
              className="tv-wishlist__row"
              data-store-key={entry.id}
              data-focus-default={index === 0 || undefined}
              aria-label={`${entry.title}. View in store`}
              onClick={() =>
                openOnStore('steam', entry.externalId, entry.title, true)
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
