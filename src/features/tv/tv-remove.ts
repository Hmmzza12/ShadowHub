import type { QueryClient } from '@tanstack/react-query'
import { useNavigate, useRouter } from '@tanstack/react-router'
import { toasts } from '@/features/feedback/toast-queue'
import { LIBRARY_COUNTS_QUERY_KEY } from '@/lib/collections-ipc'
import type { LibraryItem } from '@/lib/ipc'
import { manualIpc } from '@/lib/manual-ipc'
import { tvModal } from './tv-modal-store'

/**
 * Remove from library in Shadow Mode (design 10): the danger modal starts on "Keep it", and Remove is red and never
 * focused first. It is for a game no store manages; the game's files and save backups stay on this PC. Answers whether
 * the game was removed.
 */
export async function removeFromLibraryTv(
  game: Pick<LibraryItem, 'id' | 'title'>,
  client: QueryClient,
): Promise<boolean> {
  const answer = await tvModal.ask({
    icon: { glyph: '🗑', tone: 'danger' },
    title: `Remove ${game.title}?`,
    body: 'It leaves your library. Game files and save backups stay on this PC.',
    buttons: [
      { id: 'keep', label: 'Keep it', safe: true },
      { id: 'remove', label: 'Remove', tone: 'danger' },
    ],
  })
  if (answer !== 'remove') return false
  try {
    await manualIpc.remove(game.id)
  } catch {
    toasts.done({
      kind: 'error',
      title: 'The game could not be removed',
      detail: 'It is still in your library.',
    })
    return false
  }
  void client.invalidateQueries({ queryKey: ['library'] })
  void client.invalidateQueries({ queryKey: ['metadata'] })
  void client.invalidateQueries({ queryKey: LIBRARY_COUNTS_QUERY_KEY })
  toasts.done({ title: 'Removed from library', detail: game.title })
  return true
}

let gone: ((gameId: string) => void) | null = null

/** The shell keeps which game each screen was on; it hears here that one of them left the library. */
export function onTvGameGone(listener: (gameId: string) => void) {
  gone = listener
  return () => {
    if (gone === listener) gone = null
  }
}

/** The game left the library: from its own page, back to the screen it was opened from. Elsewhere nothing moves. */
export function useLeaveTvGame() {
  const navigate = useNavigate()
  const router = useRouter()
  return (gameId: string) => {
    if (!router.state.location.pathname.startsWith('/tv/game/')) return
    gone?.(gameId)
    if (router.history.length > 1) router.history.back()
    else void navigate({ to: '/tv' })
  }
}
