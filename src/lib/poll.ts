import type { QueryClient } from '@tanstack/react-query'
import { eventsLive } from './app-events'

// A game that is playing is announced by the backend when it ends (events.rs), so it is not polled.
const ACTIVE_LAUNCH = new Set(['waiting', 'launching'])
const ACTIVE_SCAN = new Set(['queued', 'running'])

let client: QueryClient | null = null
/** The app's query client, so polls can see whether anything is running. */
export function setPollClient(next: QueryClient | null) {
  client = next
}

function anyData<T>(key: readonly unknown[], test: (value: T) => boolean) {
  return (client?.getQueriesData<T>({ queryKey: key }) ?? []).some(
    ([, data]) => data !== undefined && test(data),
  )
}

/**
 * Whether the app has something running that its screens follow closely: a store scan, a game
 * starting or playing, a metadata refresh or artwork download. Read from the query cache.
 */
export function appBusy() {
  return (
    anyData<{ state: string }[]>(
      ['sources'],
      (list) =>
        Array.isArray(list) && list.some((s) => ACTIVE_SCAN.has(s?.state)),
    ) ||
    anyData<{ state: string }[]>(
      ['launch', 'statuses'],
      (list) =>
        Array.isArray(list) && list.some((s) => ACTIVE_LAUNCH.has(s?.state)),
    ) ||
    anyData<{ running?: boolean }>(
      ['metadata', 'progress'],
      (p) => !!p.running,
    ) ||
    anyData<{ done: number; total: number; paused: boolean }>(
      ['artwork', 'progress'],
      (p) => !p.paused && p.done < p.total,
    )
  )
}

/**
 * A `refetchInterval` that polls every `fastMs` only while something is running (a scan, a
 * game, a refresh) and not at all otherwise: backend events refresh the screens when data
 * changes (app-events.ts). Until those events are known to arrive, it keeps polling as before.
 * Polls also stop while the window is hidden or minimized (the query library pauses them).
 */
export function whileBusy(fastMs: number) {
  return () => (appBusy() || !eventsLive() ? fastMs : false)
}
