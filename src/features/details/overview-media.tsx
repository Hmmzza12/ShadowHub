import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { CachedArtwork } from '@/features/library/cached-artwork'
import { usePictureCounts } from '@/features/library/picture-counts'
import type { GameOverview, Trailer } from '@/lib/overview-ipc'
import './overview.css'

/**
 * One trailer, played in place. A trailer with a plain file (mp4 or webm) plays as it is; one that only has a stream
 * (HLS) is played with hls.js, loaded only when such a trailer is opened.
 */
function Player({ trailer }: { trailer: Trailer }) {
  const video = useRef<HTMLVideoElement>(null)
  useEffect(() => {
    const element = video.current
    if (!element) return
    const file = trailer.mp4 ?? trailer.webm
    if (file) {
      element.src = file
      void element.play().catch(() => undefined)
      return
    }
    if (!trailer.hls) return
    let gone = false
    let stop: (() => void) | null = null
    void import('hls.js').then(({ default: Hls }) => {
      if (gone || !Hls.isSupported()) return
      const hls = new Hls()
      hls.loadSource(trailer.hls!)
      hls.attachMedia(element)
      void element.play().catch(() => undefined)
      stop = () => hls.destroy()
    })
    return () => {
      gone = true
      stop?.()
    }
  }, [trailer])
  return (
    <video
      ref={video}
      className="sh-ov__video"
      controls
      playsInline
      aria-label={trailer.name}
    />
  )
}

/** The carousel: the trailers first, then the screenshots; a click on a small picture shows it large. */
export function OverviewMedia({
  overview,
}: {
  overview: GameOverview | null | undefined
}) {
  const [at, setAt] = useState(0)
  const [playing, setPlaying] = useState(false)
  usePictureCounts('screenshots', [
    ...(overview?.trailers.map((trailer) => trailer.poster ?? null) ?? []),
    ...(overview?.screenshots.map((shot) => shot.thumb) ?? []),
  ])
  if (!overview) return null
  const items = [
    ...overview.trailers.map((trailer) => ({
      kind: 'trailer' as const,
      trailer,
    })),
    ...overview.screenshots.map((shot) => ({ kind: 'shot' as const, shot })),
  ]
  if (items.length === 0) return null
  const item = items[Math.min(at, items.length - 1)]!
  const go = (next: number) => {
    setAt((next + items.length) % items.length)
    setPlaying(false)
  }
  const key = (event: KeyboardEvent) => {
    if (event.key === 'ArrowRight') go(at + 1)
    else if (event.key === 'ArrowLeft') go(at - 1)
    else return
    event.preventDefault()
  }
  return (
    <section className="sh-ov__media" aria-label="Trailers and screenshots">
      <div className="sh-ov__main">
        {item.kind === 'trailer' ? (
          playing ? (
            <Player trailer={item.trailer} />
          ) : (
            <>
              {item.trailer.poster ? (
                <CachedArtwork
                  preview={item.trailer.poster}
                  alt=""
                  className="sh-ov__image"
                  fallback={null}
                />
              ) : null}
              <button
                type="button"
                className="sh-ov__play"
                aria-label={`Play ${item.trailer.name}`}
                onClick={() => setPlaying(true)}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M8 5v14l11-7z" />
                </svg>
              </button>
              <span className="sh-ov__label">{item.trailer.name}</span>
            </>
          )
        ) : (
          <CachedArtwork
            preview={item.shot.full}
            alt="A screenshot"
            className="sh-ov__image"
            fallback={null}
          />
        )}
      </div>
      <div
        className="sh-ov__strip"
        role="group"
        aria-label="Pick a trailer or a screenshot"
        onKeyDown={key}
      >
        {items.map((entry, index) => (
          <button
            key={index}
            type="button"
            className="sh-ov__thumb"
            aria-current={index === at || undefined}
            aria-label={
              entry.kind === 'trailer'
                ? `Trailer: ${entry.trailer.name}`
                : `Screenshot ${index + 1 - overview.trailers.length}`
            }
            onClick={() => go(index)}
          >
            <CachedArtwork
              preview={
                entry.kind === 'trailer'
                  ? entry.trailer.poster
                  : entry.shot.thumb
              }
              alt=""
              className="sh-ov__image"
              fallback={null}
            />
            {entry.kind === 'trailer' ? (
              <span className="sh-ov__tag">▶ VIDEO</span>
            ) : null}
          </button>
        ))}
      </div>
    </section>
  )
}
