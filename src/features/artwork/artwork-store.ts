import { useSyncExternalStore } from 'react'
import type { PickerKind } from '@/lib/art-picker-ipc'
import type { LibraryItem } from '@/lib/ipc'

/** The game whose artwork picker is open (and the kind it opens on), if any. */
export interface Asked {
  game: LibraryItem
  kind: PickerKind
}
let current: Asked | null = null
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
const set = (asked: Asked | null) => {
  current = asked
  listeners.forEach((listener) => listener())
}

export const artworkPicker = {
  open: (game: LibraryItem, kind: PickerKind = 'cover') => set({ game, kind }),
  close: () => set(null),
  get: () => current,
}

export const useArtworkAsked = () =>
  useSyncExternalStore(subscribe, artworkPicker.get)
