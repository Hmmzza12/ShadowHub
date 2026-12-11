import { useSyncExternalStore } from 'react'

/** What the person asked to see again (Replay intro, the lab's launch animations), over whatever is on screen. */
export type LaunchKind = 'intro' | 'hexfold' | 'warp'
let current: { kind: LaunchKind; run: number; full: boolean } | null = null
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
  /** `full`: at full motion even with Reduce motion or performance mode on (the lab's demos). */
  play: (kind: LaunchKind, options: { full?: boolean } = {}) =>
    set({ kind, run: ++runs, full: options.full === true }),
  close: () => set(null),
  get: () => current,
}

export const useLaunchRequest = () =>
  useSyncExternalStore(subscribe, launchPlayer.get)

/**
 * Who owns the screen at the start. The first launch of an install plays the intro, and until it ends (Let's find your
 * games, or Skip) the welcome behind it must not start: "unknown" until the launch settings are in, "intro" while the
 * intro plays, "none" otherwise. The welcome waits for "none".
 */
export type IntroGate = 'unknown' | 'intro' | 'none'
let gate: IntroGate = 'unknown'
export const introGate = {
  get: () => gate,
  set: (next: IntroGate) => {
    if (gate === next) return
    gate = next
    listeners.forEach((listener) => listener())
  },
}
export const useIntroGate = () => useSyncExternalStore(subscribe, introGate.get)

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

/**
 * While the intro or a launch animation is on screen it takes the keys, presses and controller buttons: the screen
 * behind (Home, Shadow Mode) never sees them. This listens from the start of the app, before any screen does.
 */
let takes: ((event: Event) => void) | null = null
export function takeInput(next: ((event: Event) => void) | null) {
  takes = next
}
if (typeof window !== 'undefined') {
  for (const name of [
    'keydown',
    'pointerdown',
    'shadow-controller-action',
    'shadow-controller-activity',
  ])
    window.addEventListener(
      name,
      (event) => {
        if (!takes) return
        event.stopImmediatePropagation()
        takes(event)
      },
      true,
    )
}

/** What was last known of the launch settings, so a start that plays nothing never flashes a cover. */
const MIRROR = 'sh-launch'
export function rememberLaunch(prefs: { style: string; introSeen: boolean }) {
  try {
    window.localStorage.setItem(MIRROR, JSON.stringify(prefs))
  } catch {
    // Without storage the next start covers the screen for a moment.
  }
}
export function launchExpected() {
  try {
    const known = JSON.parse(window.localStorage.getItem(MIRROR) ?? 'null') as {
      style?: string
      introSeen?: boolean
    } | null
    return !(known && known.style === 'off' && known.introSeen === true)
  } catch {
    return true
  }
}
