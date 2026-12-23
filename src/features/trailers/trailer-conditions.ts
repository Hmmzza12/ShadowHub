import { useSyncExternalStore } from 'react'
import { listen } from '@tauri-apps/api/event'
import { useLaunchStatuses } from '@/features/library/library-data'
import { motionAllowed } from '@/features/motion/motion'
import { useOnline } from '@/features/shell/shell-data'

/** The window is minimized or in the tray (the page itself is not always told). */
let away = false
const listeners = new Set<() => void>()
let stopListening: (() => void) | null = null

function subscribeShown(listener: () => void) {
  if (listeners.size === 0) {
    let left = false
    stopListening = () => {
      left = true
    }
    listen<boolean>('shadow:hidden', (event) => {
      away = event.payload
      listeners.forEach((each) => each())
    })
      .then((unlisten) => {
        if (left) unlisten()
        else stopListening = unlisten
      })
      .catch(() => undefined)
  }
  listeners.add(listener)
  document.addEventListener('visibilitychange', listener)
  return () => {
    listeners.delete(listener)
    document.removeEventListener('visibilitychange', listener)
    if (listeners.size === 0) {
      stopListening?.()
      away = false
    }
  }
}

/** Whether the window can be seen: not minimized, not in the tray. */
export function useWindowShown() {
  return useSyncExternalStore(
    subscribeShown,
    () => document.visibilityState !== 'hidden' && !away,
  )
}

function subscribeMotion(listener: () => void) {
  const observer = new MutationObserver(listener)
  observer.observe(document.documentElement, {
    attributeFilter: ['data-motion'],
  })
  return () => observer.disconnect()
}

/** Whether things may move by themselves: not with Reduce motion or performance mode. */
export function useMotionOn() {
  return useSyncExternalStore(subscribeMotion, () => motionAllowed(true))
}

/**
 * What a trailer has to know. `quiet`: a game is starting or running, so no trailer plays, not even one that was
 * started by hand. `mayStart`: one may start by itself.
 */
export function useTrailerConditions() {
  const launches = useLaunchStatuses()
  const online = useOnline()
  const motion = useMotionOn()
  const shown = useWindowShown()
  const quiet = (launches.data ?? []).some((status) =>
    ['launching', 'waiting', 'running'].includes(status.state),
  )
  return {
    quiet,
    shown,
    mayStart: !quiet && online && motion && launches.data !== undefined,
  }
}
