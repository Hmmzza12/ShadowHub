import { useSyncExternalStore } from 'react'
import type { LibraryItem } from '@/lib/ipc'

/**
 * The game whose Properties window is open in Shadow Mode, if any. The quick menu and the game page open it; the
 * layout draws it full screen inside the canvas.
 */
let current: LibraryItem | null = null
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
const set = (game: LibraryItem | null) => {
  current = game
  listeners.forEach((listener) => listener())
}

export const tvProperties = {
  open: (game: LibraryItem) => set(game),
  close: () => set(null),
  get: () => current,
}

export const useTvProperties = () =>
  useSyncExternalStore(subscribe, tvProperties.get)
