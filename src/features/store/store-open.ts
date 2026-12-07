import { storeIpc, type StoreItem } from '@/lib/store-ipc'

/** The game's own page on its store (Steam's, or Epic's for a free game of Epic's). Nothing is bought or claimed here. */
export function openStore(
  item: Pick<StoreItem, 'storeId' | 'externalId' | 'title'>,
) {
  void storeIpc.open(
    item.storeId === 'epic' ? 'epic' : 'steam',
    item.externalId,
    item.title,
  )
}

/** "Claim on Epic ↗": the button's words; it only opens the store's own page. */
export function claimLabel(item: Pick<StoreItem, 'storeId' | 'free'>) {
  const store = item.storeId === 'epic' ? 'Epic' : 'Steam'
  return item.free?.upcoming ? `View on ${store} ↗` : `Claim on ${store} ↗`
}
