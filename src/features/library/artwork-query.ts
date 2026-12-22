import type { QueryClient } from '@tanstack/react-query'
import { limiter } from '@/lib/limit'
import { metadataIpc } from '@/lib/metadata-ipc'
import { isMissing, isOffline, isTimeout, TOO_LONG } from './picture-errors'

/**
 * Four at a time of each: the library's own pictures (files on this PC) and pictures from the web (a Store
 * list). They have separate places, so a Store page whose pictures never arrive cannot hold up the library.
 */
const libraryPlaces = limiter(4)
const webPlaces = limiter(4)

/** A file on this PC that takes longer than this gives its place to the next. */
const LIBRARY_SECONDS = 8
/**
 * The program ends a download after 8 seconds of silence, or 20 in all (`PATIENCE` in artwork.rs), and says so.
 * This is only for a program that says nothing at all.
 */
const WEB_SECONDS = 22

// ---- Whose turn it is ------------------------------------------------------------------------------------

const onScreen = new Map<string, number>()
const near = new Map<string, number>()
/** Web pictures that timed out once: their second try waits behind every first one. */
const late = new Set<string>()

/** A tile that shows this picture is on screen, or close to it, until the answer is called. */
export function pictureIs(where: 'on screen' | 'near', key: string) {
  const places = where === 'on screen' ? onScreen : near
  places.set(key, (places.get(key) ?? 0) + 1)
  return () => {
    const left = (places.get(key) ?? 1) - 1
    if (left > 0) places.set(key, left)
    else places.delete(key)
  }
}

/** On screen first, then what is close to it, then what is only fetched ahead. */
const rankOf = (key: string, again: boolean) =>
  (again ? 3 : 0) + (onScreen.has(key) ? 0 : near.has(key) ? 1 : 2)

// ---- Leaving a page --------------------------------------------------------------------------------------

let stopping: string[] = []
/** The program stops downloading this one; a page of them is said in one message. */
function stopDownload(url: string) {
  if (stopping.push(url) > 1) return
  queueMicrotask(() => {
    const urls = stopping
    stopping = []
    void metadataIpc.stopPreviews(urls).catch(() => undefined)
  })
}

// ---- Asking ----------------------------------------------------------------------------------------------

function fromLibrary(id: string, signal: AbortSignal) {
  return libraryPlaces(
    () => withinSeconds(metadataIpc.image(id), LIBRARY_SECONDS),
    { signal, rank: () => rankOf(id, false) },
  )
}

async function fromWeb(url: string, signal: AbortSignal) {
  const again = late.delete(url)
  let running = false
  const stop = () => {
    if (running) stopDownload(url)
  }
  signal.addEventListener('abort', stop)
  try {
    return await webPlaces(
      async () => {
        running = true
        try {
          // With no connection, only what is already on this PC is looked for.
          return await withinSeconds(
            navigator.onLine
              ? metadataIpc.preview(url)
              : metadataIpc.knownPreview(url),
            WEB_SECONDS,
          )
        } finally {
          running = false
        }
      },
      { signal, rank: () => rankOf(url, again) },
    )
  } catch (error) {
    if (!again && !signal.aborted && isTimeout(error)) late.add(url)
    throw error
  } finally {
    signal.removeEventListener('abort', stop)
  }
}

/** The one way a picture is asked for, so a prefetch and a tile share the same answer. */
export function artworkQuery(id?: string | null, preview?: string | null) {
  return {
    queryKey: ['artwork', id ?? preview],
    // A tile that left ends its query: a failure, never an empty answer, which would be kept for good.
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      id ? fromLibrary(id, signal) : fromWeb(preview!, signal),
    staleTime: Infinity,
    gcTime: 5 * 60_000,
    // A library picture that is not ready yet (a download still running) is asked for again shortly. One from
    // the web gets one more try, unless there is no such picture or no connection.
    retry: (failures: number, error: unknown) =>
      id
        ? failures < 2
        : failures < 1 && !isMissing(error) && !isOffline(error),
    retryDelay: 1500,
    meta: { picture: id ? 'library' : 'web' },
  }
}

/**
 * When a picture that failed is asked for again while its tile stays on the page. A failure is never kept as
 * "no picture": opening the page again asks at once, and this is for a page that stays open.
 */
export function askAgainAfter(state: { status: string; error: unknown }) {
  if (state.status !== 'error' || isMissing(state.error)) return false
  // With no connection the program answers at once, without trying: this only notices that it is back.
  return isOffline(state.error) ? 20_000 : 60_000
}

/** When Windows says the connection is back, the pictures on the page that failed are asked for at once. */
export function watchConnection(client: QueryClient) {
  const back = () => {
    void metadataIpc
      .connectionBack()
      .catch(() => undefined)
      .then(() =>
        client.refetchQueries({
          queryKey: ['artwork'],
          type: 'active',
          predicate: (query) =>
            query.meta?.picture === 'web' && query.state.status === 'error',
        }),
      )
  }
  window.addEventListener('online', back)
  return () => window.removeEventListener('online', back)
}

/** A picture that takes longer than this gives its place to the next one instead of holding it for good. */
function withinSeconds<T>(work: Promise<T>, seconds: number) {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(TOO_LONG)), seconds * 1000)
    work.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error) => {
        clearTimeout(timer)
        reject(error)
      },
    )
  })
}
