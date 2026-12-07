import { toasts } from '@/features/feedback/toast-queue'
import { storeIpc, type StoreItem } from '@/lib/store-ipc'

/** The game's own page on its store (Steam's, or Epic's for a free game of Epic's). Nothing is bought or claimed here. */
export function openStore(
  item: Pick<StoreItem, 'storeId' | 'externalId' | 'title'>,
  tv = false,
) {
  openOnStore(
    item.storeId === 'epic' ? 'epic' : 'steam',
    item.externalId,
    item.title,
    tv,
  )
}

/**
 * Opens a store's page. In TV mode a desktop browser over the fullscreen screen cannot be used with a
 * controller, so a Steam game opens in the Steam client (Big Picture when it is running); another
 * store opens its official page and a toast says where.
 */
export function openOnStore(
  store: 'steam' | 'epic' | 'gog',
  externalId: string | null,
  title: string,
  tv = false,
) {
  const opened = tv
    ? storeIpc.open(store, externalId, title, true)
    : storeIpc.open(store, externalId, title)
  void opened.then(() => {
    if (tv && store !== 'steam')
      toasts.done({ title: 'Opened on the desktop', detail: title })
  })
}

/** "Claim on Epic ↗": the button's words; it only opens the store's own page. */
export function claimLabel(item: Pick<StoreItem, 'storeId' | 'free'>) {
  const store = item.storeId === 'epic' ? 'Epic' : 'Steam'
  return item.free?.upcoming ? `View on ${store} ↗` : `Claim on ${store} ↗`
}
