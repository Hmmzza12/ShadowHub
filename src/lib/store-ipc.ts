import { invoke } from '@tauri-apps/api/core'

/** A price as the store shares it, in minor units (cents) and Steam's currency code. */
export interface StorePrice {
  currency: string
  initial: number
  current: number
  discountPercent: number
}

/**
 * A free-to-keep promotion (D64): a real 100% one, never "free to play". Epic gives the start and the
 * end; Steam gives neither, so those are null and nothing is made up.
 */
export interface FreeOffer {
  /** Not started yet: shown dimmed with "From <date>". */
  upcoming: boolean
  /** Milliseconds since 1970. */
  startsAt: number | null
  endsAt: number | null
}

export interface StoreItem {
  /** The store whose own page the game opens: "steam", or "epic" for a free game of Epic's. */
  storeId: string
  /** A Steam app id, or (Epic) the slug of the game's page on its store. */
  externalId: string
  title: string
  price: StorePrice | null
  comingSoon: boolean
  /** The library game when it is already owned here. */
  libraryGameId: string | null
  wishlistId: string | null
  /** The portrait cover, when the store has one. */
  coverUrl: string | null
  /** Empty when the game has no picture the app may fetch. */
  headerUrl: string
  heroUrl: string
  /** Set on a game of the "Free right now" list. */
  free: FreeOffer | null
}

export interface StorePage {
  items: StoreItem[]
  /** Steam could not be reached: the list is the last one seen, or empty. */
  offline: boolean
}

export type StoreList =
  'popular' | 'new' | 'soon' | 'sale' | 'free' | 'coop' | 'rpg'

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
    tv = false,
  ) => invoke<void>('store_open', { store, externalId, title, tv }),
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

/** "Thu 10 Dec": a promotion's day, in the person's own format. */
export function formatFreeDay(ms: number) {
  return new Intl.DateTimeFormat(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  }).format(new Date(ms))
}

/** "16:00": a promotion's hour, in the person's own format. */
export function formatFreeHour(ms: number) {
  return new Intl.DateTimeFormat(undefined, {
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(ms))
}

/** What a game of "Free right now" says: free to keep until when, or from when it starts. */
export function freeWords(free: FreeOffer) {
  if (free.upcoming)
    return {
      headline: free.startsAt ? `From ${formatFreeDay(free.startsAt)}` : 'Soon',
      until: null,
    }
  return {
    headline: 'Free to keep',
    until: free.endsAt ? `until ${formatFreeDay(free.endsAt)}` : null,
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
