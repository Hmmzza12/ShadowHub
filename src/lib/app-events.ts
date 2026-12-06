import { listen } from '@tauri-apps/api/event'
import type { QueryClient } from '@tanstack/react-query'
import { pulse } from '@/features/motion/moments'

/** What each backend "changed" topic refreshes (src-tauri/src/events.rs). */
const TOPICS: Record<string, readonly (readonly unknown[])[]> = {
  scan: [['sources'], ['library'], ['metadata']],
  launch: [['launch'], ['library'], ['playtime']],
  saves: [['saves'], ['library']],
  metadata: [['metadata'], ['library']],
  artwork: [['artwork'], ['library']],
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
