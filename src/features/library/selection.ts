import { useSyncExternalStore } from 'react'
import type { LibraryItem } from '@/lib/ipc'

/**
 * The game shown in the detail pane. Kept outside the library route so the pane (in the shell)
 * and the library share it, and so the pane remembers its last game when you switch lists
 * (Batch C).
 */
export interface LibrarySelection {
  game: LibraryItem | null
}

let state: LibrarySelection = { game: null }
const listeners = new Set<() => void>()

function set(next: LibrarySelection) {
  state = next
  for (const listener of listeners) listener()
}

export const librarySelection = {
  get: () => state,
  select(game: LibraryItem) {
    if (state.game?.id === game.id && state.game === game) return
    set({ game })
  },
  /** Keeps the shown game current when a page of the library is reloaded. */
  refresh(items: LibraryItem[]) {
    const fresh = state.game
      ? (items.find((item) => item.id === state.game!.id) ?? state.game)
      : null
    if (fresh !== state.game) set({ game: fresh })
  },
  /**
   * A game left the library (removed or hidden): the pane goes back to "Select a game" if it
   * showed that game. Returns whether it did, so Undo can select the game again.
   */
  clear(id: string) {
    if (state.game?.id !== id) return false
    set({ game: null })
    return true
  },
  /** For tests. */
  reset() {
    set({ game: null })
  },
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useLibrarySelection() {
  return useSyncExternalStore(
    subscribe,
    librarySelection.get,
    librarySelection.get,
  )
}
