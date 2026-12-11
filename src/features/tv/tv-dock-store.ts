import { useSyncExternalStore } from 'react'

/**
 * Whether Shadow Mode's icon bar is showing (D103). It shows with L2 / R2, or when focus goes up to it, and folds
 * away while focus moves between games.
 */
let shown = true
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
const set = (next: boolean) => {
  if (shown === next) return
  shown = next
  listeners.forEach((listener) => listener())
}

export const tvDock = {
  show: () => set(true),
  hide: () => set(false),
  get: () => shown,
}

export const useDockShown = () => useSyncExternalStore(subscribe, tvDock.get)
