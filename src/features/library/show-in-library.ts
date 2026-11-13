import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toasts } from '@/features/feedback/toast-queue'
import { LIBRARY_COUNTS_QUERY_KEY } from '@/lib/collections-ipc'
import type { LibraryItem } from '@/lib/ipc'
import { metadataIpc } from '@/lib/metadata-ipc'

/**
 * Shows a hidden game in the library again. The game's collection entry is read afresh so a
 * favourite or status set meanwhile is kept.
 */
export async function showInLibrary(gameId: string) {
  const now = await metadataIpc.details(gameId)
  await metadataIpc.collection(
    {
      gameId,
      favorite: now.collection?.favorite ?? false,
      status: now.collection?.status ?? null,
      updatedAt: now.collection?.updatedAt ?? 0,
      hidden: false,
    },
    now.revision,
  )
}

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
