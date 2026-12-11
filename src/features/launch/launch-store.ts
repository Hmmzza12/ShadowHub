import { useSyncExternalStore } from 'react'

/** What the person asked to see again (Replay intro, the lab's launch animations), over whatever is on screen. */
export type LaunchKind = 'intro' | 'hexfold' | 'warp'
let current: { kind: LaunchKind; run: number } | null = null
let runs = 0
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
const set = (next: typeof current) => {
  current = next
  listeners.forEach((listener) => listener())
}

export const launchPlayer = {
  play: (kind: LaunchKind) => set({ kind, run: ++runs }),
  close: () => set(null),
  get: () => current,
}

export const useLaunchRequest = () =>
  useSyncExternalStore(subscribe, launchPlayer.get)

/**
 * What this start plays, decided once for the window: the first launch of an install the intro, every later one the
 * chosen animation, or nothing. Asking again gives the same answer.
 */
let decision: LaunchKind | 'none' | null = null
export function decideLaunch(prefs: {
  style: 'hexfold' | 'warp' | 'off'
  introSeen: boolean
}): LaunchKind | 'none' {
  decision ??= !prefs.introSeen
    ? 'intro'
    : prefs.style === 'off'
      ? 'none'
      : prefs.style
  return decision
}
