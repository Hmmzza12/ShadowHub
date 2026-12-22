import { useEffect, useState } from 'react'
import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query'
import { toasts } from '@/features/feedback/toast-queue'
import { warmPictures } from '@/features/library/cover-cache'
import { metadataIpc } from '@/lib/metadata-ipc'
import {
  storeIpc,
  type StoreItem,
  type StoreList,
  type WishlistEntry,
} from '@/lib/store-ipc'

export const STORE_LISTS: [StoreList, string][] = [
  ['popular', 'Popular'],
  ['new', 'New releases'],
  ['soon', 'Coming soon'],
  ['sale', 'On sale'],
  ['free', 'Free right now'],
  ['coop', 'Co-op'],
  ['rpg', 'RPG'],
]

/** The picture a tile asks for first: Steam's portrait cover, else its header. */
const pictureOf = (item: StoreItem) => item.coverUrl || item.headerUrl

export function useStoreList(list: StoreList) {
  const client = useQueryClient()
  const query = useQuery({
    queryKey: ['store', 'browse', list],
    queryFn: () => storeIpc.browse(list),
    staleTime: 5 * 60_000,
    retry: false,
  })
  // D86: the list's pictures are asked for the moment the list is here, in list order (the first screen
  // first), decoded and their colours learnt, exactly like the library's covers (D75); a tile that comes
  // into view finds its picture waiting instead of starting from a grey block.
  const page = query.data
  useEffect(() => {
    if (page)
      return warmPictures(client, page.items.slice(0, 24).map(pictureOf))
  }, [client, page])
  // A6: once this list is here, the next one's first rows (and their pictures) are fetched quietly, so
  // switching lists shows pictures at once.
  const loaded = query.isSuccess
  useEffect(() => {
    if (!loaded) return
    const index = STORE_LISTS.findIndex(([id]) => id === list)
    const next = STORE_LISTS[(index + 1) % STORE_LISTS.length]![0]
    let left = false
    let release: (() => void) | undefined
    const timer = setTimeout(() => {
      void client
        .fetchQuery({
          queryKey: ['store', 'browse', next],
          queryFn: () => storeIpc.browse(next),
          staleTime: 5 * 60_000,
        })
        .then((ahead) => {
          if (!left)
            release = warmPictures(
              client,
              ahead.items.slice(0, 12).map(pictureOf),
            )
        })
        .catch(() => undefined)
    }, 1500)
    return () => {
      left = true
      clearTimeout(timer)
      release?.()
    }
  }, [client, list, loaded])
  return query
}

/** The search term settles for 350 ms before Steam is asked. */
export function useStoreSearch(term: string) {
  const [settled, setSettled] = useState('')
  useEffect(() => {
    const timer = setTimeout(() => setSettled(term.trim()), 350)
    return () => clearTimeout(timer)
  }, [term])
  const active = settled.length >= 2 && term.trim() === settled
  const query = useQuery({
    queryKey: ['store', 'search', settled],
    queryFn: () => storeIpc.search(settled),
    enabled: active,
    staleTime: 5 * 60_000,
    retry: false,
  })
  return { term: settled, active, query }
}

export function useWishlist() {
  return useQuery({
    queryKey: ['store', 'wishlist'],
    queryFn: storeIpc.wishlist,
    retry: false,
  })
}

/** The sidebar's Wishlist number: added games plus library games still marked Wanted. */
export function useWishlistCount() {
  return useQuery({
    queryKey: ['store', 'count'],
    queryFn: storeIpc.count,
    retry: false,
  })
}

function refresh(client: QueryClient) {
  return Promise.all([
    client.invalidateQueries({ queryKey: ['store'] }),
    client.invalidateQueries({ queryKey: ['library'] }),
  ])
}

/** A library game's status back and forth: Wanted is a status, so removing it clears the status. */
async function setWanted(gameId: string, wanted: boolean) {
  const details = await metadataIpc.details(gameId)
  const entry = details.collection ?? {
    gameId,
    favorite: false,
    status: null,
    hidden: false,
    updatedAt: 0,
  }
  await metadataIpc.collection(
    { ...entry, status: wanted ? 'wanted' : null },
    details.revision,
  )
}

/** ♡ on a Store game and ♡ on a Wishlist row; removing offers Undo (D50). */
export function useWishlistActions() {
  const client = useQueryClient()
  const add = useMutation({
    mutationFn: (item: Pick<StoreItem, 'externalId' | 'title'>) =>
      storeIpc.add(item.externalId, item.title),
    onSuccess: (_id, item) => {
      toasts.done({ title: 'Added to wishlist', detail: item.title })
    },
    onSettled: () => refresh(client),
  })
  const remove = useMutation({
    mutationFn: async (entry: WishlistEntry) => {
      if (entry.kind === 'wanted' && entry.gameId)
        await setWanted(entry.gameId, false)
      else await storeIpc.remove(entry.id)
      return entry
    },
    onSuccess: (entry) => {
      toasts.done({
        title: 'Removed from wishlist',
        detail: entry.title,
        action: {
          label: 'Undo',
          run: () => {
            const undo =
              entry.kind === 'wanted' && entry.gameId
                ? setWanted(entry.gameId, true)
                : storeIpc.add(entry.externalId ?? '', entry.title)
            void undo.then(() => refresh(client))
          },
        },
      })
    },
    onSettled: () => refresh(client),
  })
  const removeItem = useMutation({
    mutationFn: (item: Pick<StoreItem, 'wishlistId'>) =>
      storeIpc.remove(item.wishlistId!),
    onSettled: () => refresh(client),
  })
  return { add, remove, removeItem }
}
