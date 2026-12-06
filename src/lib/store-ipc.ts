import { invoke } from '@tauri-apps/api/core'

/** A price as the store shares it, in minor units (cents) and Steam's currency code. */
export interface StorePrice {
  currency: string
  initial: number
  current: number
  discountPercent: number
}

export interface StoreItem {
  storeId: string
  externalId: string
  title: string
  price: StorePrice | null
  comingSoon: boolean
  /** The library game when it is already owned here. */
  libraryGameId: string | null
  wishlistId: string | null
  /** Steam's portrait cover, when it has one. */
  coverUrl: string | null
  headerUrl: string
  heroUrl: string
}

export interface StorePage {
  items: StoreItem[]
  /** Steam could not be reached: the list is the last one seen, or empty. */
  offline: boolean
}

export type StoreList = 'popular' | 'new' | 'soon' | 'sale'

export interface WishlistEntry {
  /** "store" (added from the Store) or "wanted" (a library game marked Wanted). */
  kind: 'store' | 'wanted'
  id: string
  storeId: string | null
  externalId: string | null
  gameId: string | null
  title: string
  addedAt: number
  price: StorePrice | null
  coverUrl: string | null
  headerUrl: string | null
}

export interface WishlistNotice {
  movedToBacklog: number
  keptOnWishlist: number
}

export interface WishlistPage {
  entries: WishlistEntry[]
  offline: boolean
  notice: WishlistNotice | null
}

export const storeIpc = {
  browse: (list: StoreList) => invoke<StorePage>('store_browse', { list }),
  search: (term: string) => invoke<StorePage>('store_search', { term }),
  /** "View in store": the store's own page or search, opened in the browser. */
  open: (
    store: 'steam' | 'epic' | 'gog',
    externalId: string | null,
    title: string,
  ) => invoke<void>('store_open', { store, externalId, title }),
  wishlist: () => invoke<WishlistPage>('wishlist_page'),
  add: (externalId: string, title: string) =>
    invoke<string>('wishlist_add', { externalId, title }),
  remove: (id: string) => invoke<void>('wishlist_remove', { id }),
  count: () => invoke<number>('wishlist_count'),
  noticeSeen: () => invoke<void>('wishlist_notice_seen'),
}

/** "€14.99": the amount in the currency Steam sent, in the person's own format. */
export function formatPrice(price: StorePrice | null | undefined) {
  if (!price) return null
  try {
    return new Intl.NumberFormat(undefined, {
      style: 'currency',
      currency: price.currency,
    }).format(price.current / 100)
  } catch {
    return `${(price.current / 100).toFixed(2)} ${price.currency}`
  }
}

export function formatWas(price: StorePrice) {
  try {
    return new Intl.NumberFormat(undefined, {
      style: 'currency',
      currency: price.currency,
    }).format(price.initial / 100)
  } catch {
    return `${(price.initial / 100).toFixed(2)} ${price.currency}`
  }
}
