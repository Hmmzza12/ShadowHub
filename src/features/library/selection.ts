import { useSyncExternalStore } from 'react'
import type { LibraryItem } from '@/lib/ipc'

/**
 * The game shown in the detail pane. Kept outside the library route so the pane (in the shell)
 * and the library share it, and so the pane remembers its last game when you switch lists
 * (Batch C).
 */
export interface LibrarySelection {
  game: LibraryItem | null
  /** Counts the times the next game took the place of one that left, so the list can give it focus. */
  moved: number
  /** A game an Undo brought back, to be scrolled to if the list no longer shows its place. */
  back: string | null
}

let state: LibrarySelection = { game: null, moved: 0, back: null }
/** The games of the list on show, in its order, and which list that is (filter, search and sort). */
let list: LibraryItem[] = []
let listKey = ''
/** The game whose favorite, status or collections the person just changed: it may leave the list on show. */
let acted: string | null = null
/** A window about the game is open: the next one waits for it to close (`left` is the game that is to go). */
let held = false
let left: { id: string; before: LibraryItem[] } | null = null
const listeners = new Set<() => void>()

function set(next: Partial<LibrarySelection>) {
  state = { ...state, ...next }
  for (const listener of listeners) listener()
}

/** The game after the one that leaves, or the one before it at the end of the list. */
function neighbour(before: LibraryItem[], id: string, now: LibraryItem[]) {
  const at = before.findIndex((item) => item.id === id)
  if (at < 0) return null
  const fresh = new Map(now.map((item) => [item.id, item]))
  const after = before.slice(at + 1).find((item) => fresh.has(item.id))
  const found =
    after ??
    before
      .slice(0, at)
      .reverse()
      .find((item) => fresh.has(item.id))
  return found ? fresh.get(found.id)! : null
}

/** Selects the game after the one that went, if it was the selected one. */
function next() {
  const gone = left
  left = null
  if (gone && state.game?.id === gone.id)
    set({ game: neighbour(gone.before, gone.id, list), moved: state.moved + 1 })
}

export const librarySelection = {
  get: () => state,
  select(game: LibraryItem) {
    if (state.game?.id === game.id && state.game === game) return
    set({ game })
  },
  /**
   * Keeps the shown game current when a page of the library is reloaded. `key` names the list (its filter, search
   * and sort): when a game the person just changed is gone from the same list, the next one is selected.
   */
  refresh(items: LibraryItem[], key = '') {
    const before = key === listKey ? list : []
    list = items
    listKey = key
    const gone = acted
    if (gone && before.some((item) => item.id === gone)) {
      // While it is still there, a later reload may take it away.
      if (!items.some((item) => item.id === gone)) {
        acted = null
        left = { id: gone, before }
        if (!held) {
          next()
          return
        }
      }
    }
    const fresh = state.game
      ? (items.find((item) => item.id === state.game!.id) ?? state.game)
      : null
    if (fresh !== state.game) set({ game: fresh })
  },
  /**
   * A game left the library (removed or hidden): if it was the selected one, the next game of the list is, or none
   * when the list has no other. Returns whether it was, so Undo can select the game again.
   */
  leave(id: string) {
    if (state.game?.id !== id) return false
    const others = list.filter((item) => item.id !== id)
    set({ game: neighbour(list, id, others), moved: state.moved + 1 })
    return true
  },
  /** The person changed this game (favorite, status, collections, shown again): see `refresh`. */
  acted(id: string) {
    acted = id
    held = false
  },
  /** The same from a window that belongs to the game (Properties): nothing moves until `release`. */
  hold(id: string) {
    acted = id
    held = true
  },
  release() {
    held = false
    next()
  },
  /** Whether the list on show is this one, with the game selected in it. */
  shows(filter: string, id: string) {
    return listKey.split('|')[0] === filter && state.game?.id === id
  },
  /** Undo: the game is selected again, and its place is shown if the list has moved on from it. */
  putBack(game: LibraryItem) {
    set({ game, back: game.id })
  },
  shownAgain() {
    if (state.back) set({ back: null })
  },
  /** For tests. */
  reset() {
    list = []
    listKey = ''
    acted = null
    held = false
    left = null
    set({ game: null, moved: 0, back: null })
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
