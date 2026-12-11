import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { artworkQuery } from '@/features/library/artwork-query'
import { coverUrl } from '@/features/library/cover-cache'
import type { LaunchCover } from './launch-kit'

/** A cover's picture: the real one, or a gradient in its colour. */
export function CoverArt({ cover }: { cover: LaunchCover }) {
  // The bytes are already in the query cache (they were loaded and decoded before the animation started), and
  // an address made from them is the one the browser has decoded.
  const picture = useQuery({
    ...artworkQuery(cover.coverId),
    enabled: Boolean(cover.coverId),
  })
  return picture.data && picture.data.byteLength > 0 ? (
    <img src={coverUrl(picture.data)} alt="" decoding="async" />
  ) : (
    <span
      className="sh-launch__fake"
      style={{
        background: `linear-gradient(165deg, #0b0b0b 0%, ${cover.colour} 62%, #050505 100%)`,
      }}
    />
  )
}

/** The 1280 x 720 stage, scaled to the room it has. */
export function Stage({
  children,
  className,
}: {
  children: ReactNode
  className?: string
}) {
  const box = useRef<HTMLDivElement>(null)
  const [scale, setScale] = useState(1)
  useLayoutEffect(() => {
    const element = box.current
    if (!element) return
    const fit = () =>
      setScale(
        Math.min(element.clientWidth / 1280, element.clientHeight / 720) || 1,
      )
    fit()
    if (typeof ResizeObserver === 'undefined') return
    const watch = new ResizeObserver(fit)
    watch.observe(element)
    return () => watch.disconnect()
  }, [])
  return (
    <div
      ref={box}
      className={className ? `sh-launch__box ${className}` : 'sh-launch__box'}
    >
      <div
        className="sh-launch__stage"
        style={{ transform: `translate(-50%, -50%) scale(${scale})` }}
      >
        {children}
      </div>
    </div>
  )
}
