import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toasts } from '@/features/feedback/toast-queue'
import { LIBRARY_COUNTS_QUERY_KEY } from '@/lib/collections-ipc'
import type { LibraryItem } from '@/lib/ipc'
import { metadataIpc } from '@/lib/metadata-ipc'

/**
 * Shows a hidden game in the library again, or makes one a favorite again (Undo). The game's collection entry is
 * read afresh so what was set meanwhile is kept.
 */
export async function changeEntry(
  gameId: string,
  change: { hidden: false } | { favorite: true },
) {
  const now = await metadataIpc.details(gameId)
  await metadataIpc.collection(
    {
      gameId,
      favorite: now.collection?.favorite ?? false,
      status: now.collection?.status ?? null,
      updatedAt: now.collection?.updatedAt ?? 0,
      hidden: now.collection?.hidden ?? false,
      ...change,
    },
    now.revision,
  )
}

export const showInLibrary = (gameId: string) =>
  changeEntry(gameId, { hidden: false })

export function useShowInLibrary() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (game: LibraryItem) => showInLibrary(game.id),
    onSuccess: (_, game) =>
      toasts.done({ title: 'Shown in the library', detail: game.title }),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ['library'] })
      void queryClient.invalidateQueries({ queryKey: ['metadata'] })
      void queryClient.invalidateQueries({ queryKey: LIBRARY_COUNTS_QUERY_KEY })
    },
  })
}
