import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { CachedArtwork } from '@/features/library/cached-artwork'
import type { LaunchCover } from './launch-kit'

/** A cover's picture: the real one, or a gradient in its colour. */
export function CoverArt({ cover }: { cover: LaunchCover }) {
  return cover.coverId ? (
    <CachedArtwork id={cover.coverId} alt="" fallback={null} />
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
