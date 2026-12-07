import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { limiter } from '@/lib/limit'
import { animateTo, motionAllowed } from '@/features/motion/motion'
import { metadataIpc } from '@/lib/metadata-ipc'

const limitImages = limiter(4)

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

// Only local, validated raster bytes reach the WebView. No remote image URLs.
export function CachedArtwork({
  id,
  preview,
  alt,
  className = '',
  fallback,
  fade = false,
}: {
  id?: string | null
  preview?: string | null
  alt: string
  className?: string
  /** Shown instead of the default letter while there is no image. */
  fallback?: ReactNode
  /** D54: the image crossfades in over 250 ms when it arrives (backgrounds). */
  fade?: boolean
}) {
  const container = useRef<HTMLSpanElement>(null)
  const [visible, setVisible] = useState(
    typeof IntersectionObserver === 'undefined',
  )
  useEffect(() => {
    if (!container.current || typeof IntersectionObserver === 'undefined')
      return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisible(true)
          observer.disconnect()
        }
      },
      { rootMargin: '200px' },
    )
    observer.observe(container.current)
    return () => observer.disconnect()
  }, [])
  const bytes = useQuery({
    queryKey: ['artwork', id ?? preview],
    // Four at a time, and a tile that scrolled away before its turn asks for nothing.
    queryFn: ({ signal }) =>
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
    enabled: visible && Boolean(id || preview),
    staleTime: Infinity,
    gcTime: 30_000,
    // A picture that is not ready yet (a download still running) is asked for again shortly.
    retry: 2,
    retryDelay: 1500,
  })
  return (
    <span ref={container} className={`cached-artwork ${className}`}>
      {bytes.data && bytes.data.byteLength > 0 ? (
        <Raster data={bytes.data} alt={alt} fade={fade} />
      ) : fallback !== undefined ? (
        fallback
      ) : (
        <span
          className="artwork-fallback"
          role="img"
          aria-label={`${alt} — image unavailable`}
        >
          {alt.slice(0, 1).toLocaleUpperCase()}
        </span>
      )}
    </span>
  )
}
function Raster({
  data,
  alt,
  fade,
}: {
  data: ArrayBuffer
  alt: string
  fade: boolean
}) {
  const img = useRef<HTMLImageElement>(null)
  useEffect(() => {
    const url = URL.createObjectURL(new Blob([data], { type: 'image/png' }))
    if (img.current) {
      if (fade && motionAllowed()) {
        const element = img.current
        element.style.opacity = '0'
        element.onload = () =>
          void animateTo(element, { opacity: 1 }, { duration: 250 })
      }
      img.current.src = url
    }
    return () => URL.revokeObjectURL(url)
  }, [data, fade])
  return <img ref={img} alt={alt} loading="lazy" decoding="async" />
}
