import { StoreArt, Price } from '@/features/store/store-page'
import { claimLabel, openOnStore, openStore } from '@/features/store/store-open'
import {
  formatFreeDay,
  formatFreeHour,
  formatPrice,
  formatWas,
  freeWords,
  type StoreItem,
  type WishlistEntry,
} from '@/lib/store-ipc'
import './tv-store-studio.css'

/** Studio on the TV, Store and Wishlist (STV8–STV10): one game a line with its rank, a small portrait
 * cover, a light title and monospaced numbers; the focused game's cover large on the right with what
 * A and Y do. Same data and actions as the other themes. */

const rank = (index: number) => String(index + 1).padStart(2, '0')
const storeName = (item: Pick<StoreItem, 'storeId'>) =>
  item.storeId === 'epic' ? 'Epic Games Store' : 'Steam'

/** The line under a game's title: where it is sold, and until when a free game is free. */
function subline(item: StoreItem) {
  const free = item.free
  if (free && !free.upcoming && free.endsAt)
    return `${storeName(item)} · free until ${formatFreeDay(free.endsAt)}`
  return storeName(item)
}

/** What a row says on its right: yours, free to keep, from when, or the price. */
function RowState({ item }: { item: StoreItem }) {
  if (item.libraryGameId)
    return <span className="tv-srow__lib">In your library</span>
  if (item.free)
    return (
      <span className={item.free.upcoming ? 'tv-srow__soon' : 'tv-srow__free'}>
        {freeWords(item.free).headline}
      </span>
    )
  if (item.wishlistId)
    return (
      <span className="tv-srow__priced">
        <i className="tv-srow__heart" aria-label="On your wishlist">
          ♥
        </i>
        <Price item={item} />
      </span>
    )
  return <Price item={item} />
}

export function StudioStoreRow({
  item,
  index,
  first,
}: {
  item: StoreItem
  index: number
  first: boolean
}) {
  const claim = item.free && !item.free.upcoming
  return (
    <button
      type="button"
      className="tv-srow"
      data-store-key={item.externalId}
      data-focus-default={first || undefined}
      data-upcoming={item.free?.upcoming || undefined}
      aria-label={`${item.title}. ${claim ? 'Claim in store' : 'View in store'}`}
      onClick={() => openStore(item, true)}
    >
      <span className="tv-srow__rank" aria-hidden="true">
        {rank(index)}
      </span>
      <span className="tv-srow__art">
        <StoreArt
          cover={item.coverUrl}
          header={item.headerUrl}
          title={item.title}
          className="tv-cover__image"
        />
      </span>
      <span className="tv-srow__name">
        <span className="tv-srow__title">{item.title}</span>
        <span className="tv-srow__sub">{subline(item)}</span>
      </span>
      <span className="tv-srow__state">
        <RowState item={item} />
      </span>
    </button>
  )
}

/** What the focused game is, said only from what the store shared: nothing is made up. */
function sentence(item: StoreItem) {
  const free = item.free
  if (free) {
    const store = item.storeId === 'epic' ? 'the Epic Games Store' : 'Steam'
    const own = item.storeId === 'epic' ? 'Epic’s' : 'Steam’s'
    if (free.upcoming)
      return free.startsAt
        ? `Free to keep from ${formatFreeDay(free.startsAt)} on ${store}. You claim it on ${own} own page.`
        : `Free to keep soon on ${store}. You claim it on ${own} own page.`
    return free.endsAt
      ? `Free to keep on ${store} until ${formatFreeDay(free.endsAt)}. You claim it on ${own} own page.`
      : `Free to keep on ${store} while the promotion lasts. You claim it on ${own} own page.`
  }
  if (item.libraryGameId) return 'This game is in your library.'
  if (item.price && item.price.discountPercent > 0)
    return `On sale now: −${item.price.discountPercent}% on Steam.`
  return ''
}

export function StudioStoreDetail({
  item,
  onAdd,
  onRemove,
}: {
  item: StoreItem | undefined
  onAdd: () => void
  onRemove: () => void
}) {
  if (!item) return <aside className="tv-sdetail" aria-hidden="true" />
  const free = item.free
  const wishable = item.storeId === 'steam' && !item.libraryGameId
  return (
    <aside className="tv-sdetail" aria-label="Selected game">
      <div className="tv-sdetail__art">
        <StoreArt
          cover={item.coverUrl}
          header={item.headerUrl}
          title={item.title}
          className="tv-cover__image"
        />
      </div>
      <h2 className="tv-sdetail__title">{item.title}</h2>
      <p className="tv-sdetail__line">{sentence(item)}</p>
      <p className="tv-sdetail__facts">
        <span>{storeName(item)}</span>
        {free && !free.upcoming && free.endsAt ? (
          <span>
            Free until {formatFreeDay(free.endsAt)} ·{' '}
            {formatFreeHour(free.endsAt)}
          </span>
        ) : null}
      </p>
      <div className="tv-sdetail__actions">
        <button
          type="button"
          tabIndex={-1}
          className="tv-sbtn tv-sbtn--main"
          onClick={() => openStore(item, true)}
        >
          {free ? claimLabel(item) : 'Store page ↗'}
        </button>
        {wishable ? (
          <button
            type="button"
            tabIndex={-1}
            className="tv-sbtn"
            onClick={item.wishlistId ? onRemove : onAdd}
          >
            {item.wishlistId ? '♥ On wishlist' : '♡ Wishlist'}
          </button>
        ) : null}
      </div>
    </aside>
  )
}

/** "added 3 days ago": how long a game has been on the wishlist. */
function addedWords(ms: number) {
  const days = Math.floor((Date.now() - ms) / 86_400_000)
  if (days <= 0) return 'added today'
  if (days === 1) return 'added yesterday'
  if (days < 14) return `added ${days} days ago`
  return `added ${new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(new Date(ms))}`
}

function WishState({ entry }: { entry: WishlistEntry }) {
  if (!entry.price) return <Price item={{ price: null, comingSoon: false }} />
  return (
    <span className="sh-store-price">
      {entry.price.discountPercent > 0 ? (
        <>
          <b className="sh-store-sale">−{entry.price.discountPercent}%</b>
          <s>{formatWas(entry.price)}</s>
        </>
      ) : null}
      <strong>{formatPrice(entry.price)}</strong>
    </span>
  )
}

export function StudioWishRow({
  entry,
  index,
}: {
  entry: WishlistEntry
  index: number
}) {
  return (
    <button
      type="button"
      className="tv-srow"
      data-store-key={entry.id}
      data-focus-default={index === 0 || undefined}
      aria-label={`${entry.title}. View in store`}
      onClick={() => openOnStore('steam', entry.externalId, entry.title, true)}
    >
      <span className="tv-srow__rank" aria-hidden="true">
        {rank(index)}
      </span>
      <span className="tv-srow__art">
        <StoreArt
          cover={entry.coverUrl}
          header={entry.headerUrl}
          title={entry.title}
          className="tv-cover__image"
        />
      </span>
      <span className="tv-srow__name">
        <span className="tv-srow__title">{entry.title}</span>
        <span className="tv-srow__sub">
          {entry.kind === 'wanted'
            ? 'Marked Wanted in your library'
            : `Steam · ${addedWords(entry.addedAt)}`}
        </span>
      </span>
      <span className="tv-srow__state">
        <WishState entry={entry} />
      </span>
    </button>
  )
}

export function StudioWishDetail({
  entry,
}: {
  entry: WishlistEntry | undefined
}) {
  if (!entry) return <aside className="tv-sdetail" aria-hidden="true" />
  const sale = entry.price && entry.price.discountPercent > 0
  return (
    <aside className="tv-sdetail" aria-label="Selected game">
      <div className="tv-sdetail__art">
        <StoreArt
          cover={entry.coverUrl}
          header={entry.headerUrl}
          title={entry.title}
          className="tv-cover__image"
        />
      </div>
      <h2 className="tv-sdetail__title">{entry.title}</h2>
      <p className="tv-sdetail__line">
        {sale ? `On sale now: −${entry.price!.discountPercent}% on Steam.` : ''}
      </p>
      <p className="tv-sdetail__facts">
        <span>{entry.kind === 'wanted' ? 'Wanted' : 'Steam'}</span>
      </p>
      <div className="tv-sdetail__actions">
        <button
          type="button"
          tabIndex={-1}
          className="tv-sbtn tv-sbtn--main"
          onClick={() =>
            openOnStore('steam', entry.externalId, entry.title, true)
          }
        >
          Store page ↗
        </button>
        <button
          type="button"
          tabIndex={-1}
          className="tv-sbtn"
          onClick={() => openOnStore('epic', null, entry.title, true)}
        >
          Epic
        </button>
        <button
          type="button"
          tabIndex={-1}
          className="tv-sbtn"
          onClick={() => openOnStore('gog', null, entry.title, true)}
        >
          GOG
        </button>
      </div>
    </aside>
  )
}
