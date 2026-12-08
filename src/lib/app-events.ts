import { listen } from '@tauri-apps/api/event'
import type { QueryClient } from '@tanstack/react-query'
import { pulse } from '@/features/motion/moments'

/** What each backend "changed" topic refreshes (src-tauri/src/events.rs). */
const TOPICS: Record<string, readonly (readonly unknown[])[]> = {
  scan: [['sources'], ['library'], ['metadata'], ['profile']],
  launch: [['launch'], ['library'], ['playtime'], ['profile']],
  saves: [['saves'], ['library']],
  metadata: [['metadata'], ['library'], ['profile']],
  artwork: [['artwork'], ['library'], ['profile']],
  cloud: [['cloud'], ['library'], ['saves']],
  wishlist: [['store'], ['library']],
}

let live = false
/** Whether backend events arrive; until then status polls keep their old rate. */
export function eventsLive() {
  return live
}
/** For tests: behave as if the backend's events arrive. */
export function setEventsLive(value: boolean) {
  live = value
}

/**
 * Poll timers armed while events were not yet known to arrive (`whileBusy`) are cancelled the moment
 * they are: each observer recomputes its refetch interval now, which is `false` while nothing runs,
 * instead of waiting for its next poll to find that out (C1: nothing is left ticking while idle).
 */
export function stopIdlePolls(client: QueryClient) {
  for (const query of client.getQueryCache().getAll())
    for (const observer of query.observers)
      observer.setOptions(observer.options)
}

/** Refreshes the screens that show `topic`. */
export function refreshFor(client: QueryClient, topic: string) {
  return Promise.all(
    (TOPICS[topic] ?? []).map((queryKey) =>
      client.invalidateQueries({ queryKey }),
    ),
  )
}

/**
 * Screens refresh when the backend says something changed (a scan finished, a session was
 * saved, a backup made, a metadata or artwork job done, a Cloud sync done), and once when the
 * window regains focus, to catch changes made outside the app. Nothing polls while idle.
 */
export function subscribeAppEvents(client: QueryClient) {
  let stop: (() => void) | null = null
  let cancelled = false
  listen<string>('shadow:changed', (event) => {
    void refreshFor(client, event.payload)
    // D54: a save backup finished: the saves colour on screen swells once.
    if (event.payload === 'saves')
      document
        .querySelectorAll<HTMLElement>('[data-saves-pulse]')
        .forEach((element) => void pulse(element))
  })
    .then((unlisten) => {
      if (cancelled) unlisten()
      else {
        stop = unlisten
        live = true
        stopIdlePolls(client)
      }
    })
    .catch(() => {
      live = false
    })
  let last = 0
  const focus = () => {
    const now = Date.now()
    if (now - last < 2000) return
    last = now
    void client.invalidateQueries()
  }
  window.addEventListener('focus', focus)
  return () => {
    cancelled = true
    live = false
    stop?.()
    window.removeEventListener('focus', focus)
  }
}
