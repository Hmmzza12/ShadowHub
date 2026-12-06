import { toasts } from '@/features/feedback/toast-queue'
import { playIpc, type LibraryItem } from '@/lib/ipc'

/** "Open folder": the game's own folder; one that is gone says so and nothing opens. */
export function useOpenFolder(game: Pick<LibraryItem, 'id' | 'title'>) {
  return () =>
    playIpc.openFolder(game.id).catch(() =>
      toasts.done({
        title: 'That folder wasn’t found',
        detail: `${game.title} has no folder SHADOW HUB can open right now.`,
      }),
    )
}
