import { limiter } from '@/lib/limit'
import { metadataIpc } from '@/lib/metadata-ipc'

const limitImages = limiter(4)

/** The one way a picture is asked for, so a prefetch and a tile share the same answer. */
export function artworkQuery(id?: string | null, preview?: string | null) {
  return {
    queryKey: ['artwork', id ?? preview],
    // Four at a time, and a tile that scrolled away before its turn asks for nothing.
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      limitImages(() => {
        // The query was cancelled (the tile left before its turn): skip the work, and fail rather
        // than answer. An empty answer would be kept for good and the tile would stay blank when it
        // came back; a failed query is asked again when the tile returns.
        if (signal.aborted)
          return Promise.reject(new DOMException('Cancelled', 'AbortError'))
        return withinSeconds(
          id ? metadataIpc.image(id) : metadataIpc.preview(preview!),
          30,
        )
      }),
    staleTime: Infinity,
    gcTime: 5 * 60_000,
    // A picture that is not ready yet (a download still running) is asked for again shortly.
    retry: 2,
    retryDelay: 1500,
  }
}

/** A picture that takes longer than this gives its place to the next one instead of holding it for good. */
function withinSeconds<T>(work: Promise<T>, seconds: number) {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error('Artwork took too long')),
      seconds * 1000,
    )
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
