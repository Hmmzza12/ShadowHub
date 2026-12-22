import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { animateTo, motionAllowed } from '@/features/motion/motion'
import { artworkQuery, askAgainAfter, pictureIs } from './artwork-query'
import { coverUrl, keepDecoded } from './cover-cache'
import { isMissing } from './picture-errors'

// Only local, validated raster bytes reach the WebView. No remote image URLs.
export function CachedArtwork({
  id,
  preview,
  alt,
  className = '',
  fallback,
  fade = false,
  skeleton = false,
  orElse = false,
  tint,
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
  /** The fallback is another picture of the same thing: it takes over as soon as this one fails. */
  orElse?: boolean
  /** The colour the calm block has while the picture is on its way (D75): the picture's own, when it is known. */
  tint?: string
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
    refetchInterval: (query) => (id ? false : askAgainAfter(query.state)),
  })
  // Bytes the browser could not draw: the fallback shows instead of a broken image (a picture that
  // arrives again, new bytes, gets its chance).
  const [broken, setBroken] = useState<ArrayBuffer | undefined>()
  // While the picture is on its way (or its tile has not scrolled into view) a calm block stands in,
  // not the letter tile; the letter tile is for a picture that does not exist (A6). One from the web that
  // could not be fetched just now does exist: the calm block stays, and it is asked for again.
  const failed = orElse
    ? bytes.errorUpdateCount > 0
    : bytes.isError && (Boolean(id) || isMissing(bytes.error))
  const waiting = skeleton && (id || preview) && !bytes.data && !failed
  const key = id ?? preview
  const received = bytes.data
  const arrived = received !== undefined
  useEffect(() => {
    // Until its picture is here, the tile says where it is: what is on screen is fetched first.
    if (!key || arrived || !visible) return
    const leaveNear = pictureIs('near', key)
    if (!container.current || typeof IntersectionObserver === 'undefined')
      return leaveNear
    let leaveScreen: (() => void) | null = null
    const observer = new IntersectionObserver((entries) => {
      const shown = entries.at(-1)?.isIntersecting ?? false
      if (shown) leaveScreen ??= pictureIs('on screen', key)
      else {
        leaveScreen?.()
        leaveScreen = null
      }
    })
    observer.observe(container.current)
    return () => {
      observer.disconnect()
      leaveScreen?.()
      leaveNear()
    }
  }, [key, arrived, visible])
  useEffect(() => {
    // Decoded as soon as it is here, kept, and its colour learnt for the next time (D75).
    if (key && received && received.byteLength > 0)
      void keepDecoded(key, received)
  }, [key, received])
  return (
    <span ref={container} className={`cached-artwork ${className}`}>
      {bytes.data && bytes.data.byteLength > 0 && broken !== bytes.data ? (
        <Raster
          data={bytes.data}
          alt={alt}
          fade={fade}
          onBroken={() => setBroken(bytes.data)}
        />
      ) : waiting ? (
        <span
          className="artwork-skeleton"
          aria-hidden="true"
          style={tint ? { background: tint } : undefined}
        />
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
  onBroken,
}: {
  data: ArrayBuffer
  alt: string
  fade: boolean
  onBroken: () => void
}) {
  const img = useRef<HTMLImageElement>(null)
  // D75: the address is the same every time these bytes are drawn, and it is in the markup, so a tile that
  // comes back paints the picture the browser already has decoded instead of starting again.
  const url = coverUrl(data)
  useEffect(() => {
    const element = img.current
    if (!element || !fade || !motionAllowed() || element.complete) return
    element.style.opacity = '0'
    element.onload = () =>
      void animateTo(element, { opacity: 1 }, { duration: 250 })
  }, [url, fade])
  return (
    <img ref={img} src={url} alt={alt} decoding="async" onError={onBroken} />
  )
}
