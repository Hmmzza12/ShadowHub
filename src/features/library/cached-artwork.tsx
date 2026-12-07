import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { animateTo, motionAllowed } from '@/features/motion/motion'
import { artworkQuery } from './artwork-query'

// Only local, validated raster bytes reach the WebView. No remote image URLs.
export function CachedArtwork({
  id,
  preview,
  alt,
  className = '',
  fallback,
  fade = false,
  skeleton = false,
}: {
  id?: string | null
  preview?: string | null
  alt: string
  className?: string
  /** Shown instead of the default letter while there is no image. */
  fallback?: ReactNode
  /** D54: the image crossfades in over 250 ms when it arrives (backgrounds). */
  fade?: boolean
  /** A calm block shows while the picture loads (no shimmer); the fallback only when there is none. */
  skeleton?: boolean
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
    ...artworkQuery(id, preview),
    enabled: visible && Boolean(id || preview),
  })
  // While the picture is on its way (or its tile has not scrolled into view) a calm block stands in,
  // not the letter tile; the letter tile is for a picture that does not exist (A6).
  const waiting = skeleton && (id || preview) && !bytes.data && !bytes.isError
  return (
    <span ref={container} className={`cached-artwork ${className}`}>
      {bytes.data && bytes.data.byteLength > 0 ? (
        <Raster data={bytes.data} alt={alt} fade={fade} />
      ) : waiting ? (
        <span className="artwork-skeleton" aria-hidden="true" />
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
