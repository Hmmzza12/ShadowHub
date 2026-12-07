import { openStore } from '@/features/store/store-open'
import { StoreArt, StoreStatus } from '@/features/store/store-page'
import { type StoreItem } from '@/lib/store-ipc'
import './tv.css'
import './tv-store.css'

/** One Store card on the TV: A opens the store's own page, Y (handled by the screen) wishlists it. */
export function StoreTile({
  item,
  first,
}: {
  item: StoreItem
  first: boolean
}) {
  return (
    <button
      type="button"
      className="tv-store-tile"
      data-store-key={item.externalId}
      data-focus-default={first || undefined}
      data-upcoming={item.free?.upcoming || undefined}
      aria-label={`${item.title}. ${item.free && !item.free.upcoming ? 'Claim in store' : 'View in store'}`}
      onClick={() => openStore(item, true)}
    >
      <span className="tv-store-tile__art">
        <StoreArt
          cover={item.coverUrl}
          header={item.headerUrl}
          title={item.title}
          className="tv-cover__image"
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
