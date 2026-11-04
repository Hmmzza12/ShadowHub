import { useSyncExternalStore } from 'react'
import type { LibraryItem } from '@/lib/ipc'

/**
 * The game shown in the detail pane, and the one whose full details are open. Kept outside the
 * library route so the pane (in the shell) and the library share it, and so the pane remembers its
 * last game when you switch lists (Batch C).
 */
export interface LibrarySelection {
  game: LibraryItem | null
  details: LibraryItem | null
}

let state: LibrarySelection = { game: null, details: null }
const listeners = new Set<() => void>()

function set(next: LibrarySelection) {
  state = next
  for (const listener of listeners) listener()
}

export const librarySelection = {
  get: () => state,
  select(game: LibraryItem) {
    if (state.game?.id === game.id && state.game === game) return
    set({ ...state, game })
  },
  openDetails(game: LibraryItem) {
    set({ game, details: game })
  },
  closeDetails() {
    set({ ...state, details: null })
  },
  /** Keeps the shown game current when a page of the library is reloaded. */
  refresh(items: LibraryItem[]) {
    const fresh = (current: LibraryItem | null) =>
      current ? (items.find((item) => item.id === current.id) ?? current) : null
    const game = fresh(state.game)
    const details = fresh(state.details)
    if (game !== state.game || details !== state.details) set({ game, details })
  },
  /** For tests. */
  reset() {
    set({ game: null, details: null })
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
