import { useEffect, useRef, useState } from 'react'
import { playSound } from '@/features/sound/engine'
import { SaleBadge } from '@/features/store/sale-badge'
import { flyHeart } from '@/features/motion/pack-1'
import { useNavigate } from '@tanstack/react-router'
import { ArtFallback, HeroFallback } from '@/components/library/game-art'
import { Button } from '@/components/feedback/button'
import { Icon } from '@/components/icons'
import {
  useIsAurora,
  useIsStudio,
} from '@/features/appearance/appearance-context'
import { CachedArtwork } from '@/features/library/cached-artwork'
import { placeholderColour } from '@/features/library/cover-cache'
import {
  formatPrice,
  formatWas,
  freeWords,
  type StoreItem,
} from '@/lib/store-ipc'
import { claimLabel, openStore } from './store-open'
import {
  STORE_LISTS,
  useStoreList,
  useStoreSearch,
  useWishlistActions,
} from './store-data'
import './store.css'

/** What a Store game's card says: whether it is yours, wanted, or what it costs. */
export function StoreStatus({ item }: { item: StoreItem }) {
  if (item.libraryGameId)
    return (
      <span className="sh-store-status">
        <i className="sh-dot sh-dot--saves" aria-hidden="true" />
        In your library
      </span>
    )
  if (item.wishlistId)
    return (
      <span className="sh-store-status">
        <i className="sh-store-heart" aria-hidden="true">
          ♥
        </i>
        On your wishlist
      </span>
    )
  if (item.free) return <FreeStatus item={item} />
  return <Price item={item} />
}

/** "Free to keep until Thu 10 Dec", or the dimmed "From Thu 10 Dec" of a promotion still to come. */
export function FreeStatus({ item }: { item: Pick<StoreItem, 'free'> }) {
  if (!item.free) return null
  const { headline, until } = freeWords(item.free)
  return (
    <span
      className={
        item.free.upcoming
          ? 'sh-store-status sh-store-status--next'
          : 'sh-store-status sh-store-status--free'
      }
    >
      <b>{headline}</b>
      {until ? <span className="sh-store-status__until">{until}</span> : null}
    </span>
  )
}

export function Price({
  item,
}: {
  item: Pick<StoreItem, 'price' | 'comingSoon'>
}) {
  if (item.comingSoon && !item.price)
    return (
      <span className="sh-store-price sh-store-price--none">
        Not for sale yet
      </span>
    )
  const price = item.price
  if (!price)
    return (
      <span className="sh-store-price sh-store-price--none">
        See price in store
      </span>
    )
  // "Free to play" is a price, not a promotion.
  if (price.current === 0 && price.initial === 0)
    return (
      <span className="sh-store-price">
        <strong>Free to play</strong>
      </span>
    )
  if (price.discountPercent > 0)
    return (
      <span className="sh-store-price">
        <b className="sh-store-sale">
          <SaleBadge percent={price.discountPercent} />
        </b>
        <s>{formatWas(price)}</s>
        <strong>{formatPrice(price)}</strong>
        <span className="sh-store-price__where"> on Steam</span>
      </span>
    )
  return (
    <span className="sh-store-price">
      <strong>{formatPrice(price)}</strong>
      <span className="sh-store-price__where"> on Steam</span>
    </span>
  )
}

/**
 * A game's picture, always in a portrait frame (B3): Steam's portrait cover when it has one;
 * otherwise its header picture centred over a blurred copy of itself (never stretched); otherwise
 * the generated tile with its name. Remote pictures reach the page through the app's own checked
 * image fetch, the same cache the library uses, and while one is on its way the frame has the
 * picture's own colour (D75, D86), never a grey block.
 */
export function StoreArt({
  cover,
  header,
  title,
  className,
}: {
  cover: string | null
  header: string | null
  title: string
  className: string
}) {
  const tile = <ArtFallback title={title} />
  const tint = placeholderColour([cover, header], title)
  const fromHeader = header ? (
    <span
      className="sh-store-art sh-store-art--header"
      style={{ background: tint }}
    >
      <CachedArtwork
        preview={header}
        alt=""
        className="sh-store-art__bg"
        fallback={null}
      />
      <CachedArtwork
        preview={header}
        alt=""
        className={`sh-store-art__fit ${className}`}
        fallback={tile}
        skeleton
        tint={tint}
      />
    </span>
  ) : (
    tile
  )
  return cover ? (
    <CachedArtwork
      preview={cover}
      alt=""
      className={`sh-store-art__cover ${className}`}
      fallback={fromHeader}
      orElse
      skeleton
      tint={tint}
    />
  ) : (
    fromHeader
  )
}

function Heart({
  item,
  onAdd,
  onRemove,
}: {
  item: StoreItem
  onAdd: () => void
  onRemove: () => void
}) {
  // The wishlist keeps Steam games; an Epic game has no heart.
  if (item.libraryGameId || item.storeId !== 'steam') return null
  const on = !!item.wishlistId
  return (
    <button
      type="button"
      className="sh-store-heart-btn"
      aria-pressed={on}
      aria-label={
        on
          ? `Remove ${item.title} from wishlist`
          : `Add ${item.title} to wishlist`
      }
      onClick={(event) => {
        if (on) {
          onRemove()
          return
        }
        // D66 (5): the heart pops and a copy flies to the sidebar's wishlist count.
        const heart = event.currentTarget
          .firstElementChild as HTMLElement | null
        const target = document.querySelector<HTMLElement>(
          '[aria-label^="Wishlist"] .sh-nav-item__count, [aria-label^="Wishlist"] .sh-nav-item__icon',
        )
        if (heart) void flyHeart(heart, target, () => {})
        playSound('wishlist')
        onAdd()
      }}
    >
      <span aria-hidden="true">{on ? '♥' : '♡'}</span>
    </button>
  )
}

function Card({
  item,
  onAdd,
  onRemove,
}: {
  item: StoreItem
  onAdd: () => void
  onRemove: () => void
}) {
  return (
    <li
      className="sh-store-card"
      data-upcoming={item.free?.upcoming || undefined}
    >
      <div className="sh-store-card__art">
        <button
          type="button"
          className="sh-store-card__open"
          aria-label={`View ${item.title} in store`}
          onClick={() => openStore(item)}
        >
          <StoreArt
            cover={item.coverUrl}
            header={item.headerUrl}
            title={item.title}
            className="sh-store-card__image"
          />
        </button>
        <Heart item={item} onAdd={onAdd} onRemove={onRemove} />
      </div>
      <h3 className="sh-store-card__title">{item.title}</h3>
      <p className="sh-store-card__meta">
        <StoreStatus item={item} />
      </p>
      {item.free ? (
        <button
          type="button"
          className="sh-store-claim"
          onClick={() => openStore(item)}
        >
          {claimLabel(item)}
        </button>
      ) : null}
    </li>
  )
}

const EYEBROW: Record<string, string> = {
  popular: 'Popular right now',
  new: 'New release',
  soon: 'Coming soon',
  sale: 'On sale',
  free: 'Free right now',
  coop: 'Co-op',
  rpg: 'RPG',
}
const HEADING: Record<string, string> = {
  popular: 'Popular now',
  new: 'New releases',
  soon: 'Coming soon',
  sale: 'On sale now',
  free: 'Free right now',
  coop: 'Co-op games',
  rpg: 'RPG games',
}

function Featured({
  item,
  list,
  onAdd,
  onRemove,
}: {
  item: StoreItem
  list: string
  onAdd: () => void
  onRemove: () => void
}) {
  return (
    <section className="sh-store-featured" aria-label="Featured game">
      <CachedArtwork
        preview={item.heroUrl}
        alt=""
        className="sh-store-featured__image"
        fallback={<HeroFallback title={item.title} />}
        fade
      />
      <div className="sh-store-featured__text">
        <p className="sh-store-featured__eyebrow">{EYEBROW[list]}</p>
        <h2>{item.title}</h2>
        <div className="sh-store-featured__actions">
          {item.libraryGameId ? null : item.wishlistId ? (
            <Button variant="secondary" onClick={onRemove}>
              ♥ On your wishlist
            </Button>
          ) : (
            <Button onClick={onAdd}>♡ Add to wishlist</Button>
          )}
          <Button variant="secondary" onClick={() => openStore(item)}>
            View in store ↗
          </Button>
          <StoreStatus item={item} />
        </div>
      </div>
    </section>
  )
}

/** DISCOVER › Store (OB4, AU8, ST10, STV): Steam's public lists and search; nothing is bought here. */
export function StorePage() {
  const navigate = useNavigate()
  const aurora = useIsAurora()
  const studio = useIsStudio()
  const [list, setList] = useState<(typeof STORE_LISTS)[number][0]>('popular')
  const [term, setTerm] = useState('')
  const search = useStoreSearch(term)
  const browse = useStoreList(list)
  const { add, removeItem } = useWishlistActions()
  const field = useRef<HTMLInputElement>(null)
  const goToField = () => {
    field.current?.focus()
    field.current?.select()
  }
  // Ctrl K on this page searches the Store, not the library: it goes to this field.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'k')
        return
      event.preventDefault()
      event.stopPropagation()
      field.current?.focus()
      field.current?.select()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])
  const searching = term.trim().length > 0
  const page = searching ? search.query.data : browse.data
  const pending =
    (searching ? search.active && search.query.isPending : browse.isPending) ||
    (searching && !search.active)
  const failed = searching ? search.query.isError : browse.isError
  const items = page?.items ?? []
  const featured = !searching && list === 'popular' ? items[0] : undefined
  const rest = featured ? items.slice(1) : items
  const act = (item: StoreItem) => ({
    onAdd: () => add.mutate(item),
    onRemove: () => removeItem.mutate(item),
  })
  return (
    <section
      className="sh-store"
      data-variant={aurora ? 'aurora' : studio ? 'studio' : 'obsidian'}
      aria-labelledby="store-title"
    >
      <header className="sh-store__head">
        <h1 id="store-title">Store</h1>
        <div className="sh-store__search" role="search">
          <input
            ref={field}
            type="search"
            aria-label="Search any game"
            value={term}
            placeholder="Search any game on Steam"
            maxLength={80}
            onChange={(event) => setTerm(event.target.value)}
          />
          {/* The Search button goes to this field (never to a game's page), like Ctrl K. */}
          <button
            type="button"
            className="sh-store__search-button"
            aria-label="Search the Store"
            title="Search the Store (Ctrl K)"
            onClick={goToField}
          >
            <Icon name="search" size={18} />
          </button>
          <kbd className="sh-store__kbd" aria-hidden="true">
            Ctrl K
          </kbd>
        </div>
        <p className="sh-store__credit">
          Game info and prices from Steam · free games from Epic and Steam
        </p>
      </header>

      <div className="sh-store__filters" role="group" aria-label="Lists">
        {STORE_LISTS.map(([id, label]) => (
          <button
            key={id}
            type="button"
            aria-pressed={!searching && list === id}
            onClick={() => {
              setTerm('')
              setList(id)
            }}
          >
            {label}
          </button>
        ))}
        <button
          type="button"
          onClick={() =>
            void navigate({
              to: '/discover/$page',
              params: { page: 'wishlist' },
            })
          }
        >
          Wishlist →
        </button>
      </div>

      {page?.offline ? (
        <div className="sh-alert sh-alert--warning" role="status">
          <span>
            {searching ? (
              <b>Steam can’t be reached right now.</b>
            ) : (
              <b>This list isn’t available right now.</b>
            )}{' '}
            {items.length
              ? 'Showing the last list SHADOW HUB saw.'
              : 'Check your connection and try again.'}
          </span>
        </div>
      ) : null}
      {failed ? (
        <div className="sh-alert sh-alert--problem" role="alert">
          <span>
            <b>The store couldn’t be read.</b> Your library is not affected.
          </span>
        </div>
      ) : null}

      {pending ? (
        <div className="sh-store__loading" role="status" aria-busy="true">
          Loading the store…
        </div>
      ) : null}

      {featured ? (
        <Featured item={featured} list={list} {...act(featured)} />
      ) : null}

      {!pending && !failed && items.length === 0 && !page?.offline ? (
        <p className="sh-store__empty">
          {searching
            ? `No games match “${term.trim()}”. Try another name.`
            : list === 'free'
              ? 'No games are free to keep right now.'
              : 'Nothing to show in this list right now.'}
        </p>
      ) : null}

      {rest.length ? (
        <>
          <h2 className="sh-store__section">
            {searching ? `Results for “${term.trim()}”` : HEADING[list]}
          </h2>
          <ul className="sh-store__grid" aria-label={HEADING[list]}>
            {rest.map((item) => (
              <Card key={item.externalId} item={item} {...act(item)} />
            ))}
          </ul>
        </>
      ) : null}
      <p className="sh-store__note">
        Buying always happens in the store. “View in store” and “Claim” open the
        game’s official page in your browser; SHADOW HUB never buys, claims or
        downloads games. Prices come from Steam when it shares them.
      </p>
    </section>
  )
}
