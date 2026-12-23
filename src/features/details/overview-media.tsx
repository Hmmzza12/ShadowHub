import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { CachedArtwork } from '@/features/library/cached-artwork'
import { usePictureCounts } from '@/features/library/picture-counts'
import { trailerName } from '@/features/trailers/trailer-name'
import { useTrailerConditions } from '@/features/trailers/trailer-conditions'
import { playTrailer } from '@/features/trailers/trailer-video'
import type { GameOverview, Trailer } from '@/lib/overview-ipc'
import './overview.css'

/** How long the page has to settle before its trailer starts by itself. */
const START_AFTER = 600

/**
 * One trailer, played in place over its picture, which stays until the video moves. It waits while the window is
 * hidden, and leaving it stops it and its download.
 */
function Player({
  trailer,
  name,
  startMuted,
  waiting,
  onStop,
}: {
  trailer: Trailer
  name: string
  startMuted: boolean
  waiting: boolean
  onStop: () => void
}) {
  const video = useRef<HTMLVideoElement>(null)
  const [muted, setMuted] = useState(startMuted)
  const [moving, setMoving] = useState(false)
  const stopped = useRef(onStop)
  useEffect(() => {
    stopped.current = onStop
  })
  useEffect(() => {
    const element = video.current
    if (!element) return
    element.muted = startMuted
    return playTrailer(element, trailer, { onFail: () => stopped.current() })
  }, [trailer, startMuted])
  const resume = useRef(false)
  useEffect(() => {
    const element = video.current
    if (!element) return
    if (waiting) {
      resume.current = !element.paused
      element.pause()
    } else if (resume.current) {
      resume.current = false
      void element.play()?.catch(() => undefined)
    }
  }, [waiting])
  return (
    <>
      <video
        ref={video}
        className="sh-ov__video"
        data-moving={moving || undefined}
        controls
        playsInline
        aria-label={name}
        onPlaying={() => setMoving(true)}
        onVolumeChange={(event) =>
          setMuted(
            event.currentTarget.muted || event.currentTarget.volume === 0,
          )
        }
        onEnded={onStop}
      />
      <button
        type="button"
        className="sh-ov__sound"
        aria-label={muted ? 'Turn sound on' : 'Turn sound off'}
        title={muted ? 'Turn sound on' : 'Turn sound off'}
        onClick={() => {
          const element = video.current
          if (!element) return
          if (muted && element.volume === 0) element.volume = 1
          element.muted = !muted
          setMuted(!muted)
        }}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M4.5 9.5h3L12 5.5v13l-4.5-4h-3z" />
          {muted ? (
            <path d="M16 9.5l5 5M21 9.5l-5 5" />
          ) : (
            <path d="M15.5 9.2a4 4 0 0 1 0 5.6M18 6.6a7.6 7.6 0 0 1 0 10.8" />
          )}
        </svg>
      </button>
    </>
  )
}

/**
 * The carousel: the trailers first, then the screenshots; a click on a small picture shows it large. The first trailer
 * starts by itself, without sound, once for each time the page is opened (never with Reduce motion or offline). Any
 * trailer stops when a game starts.
 */
export function OverviewMedia({
  overview,
}: {
  overview: GameOverview | null | undefined
}) {
  const [at, setAt] = useState(0)
  const [playing, setPlaying] = useState<'muted' | 'sound' | null>(null)
  const [started, setStarted] = useState(false)
  const { quiet, shown, mayStart } = useTrailerConditions()
  if (playing && quiet) setPlaying(null)
  const starts =
    !started && at === 0 && mayStart && shown && !!overview?.trailers.length
  useEffect(() => {
    if (!starts) return
    const timer = setTimeout(() => {
      setStarted(true)
      setPlaying('muted')
    }, START_AFTER)
    return () => clearTimeout(timer)
  }, [starts])
  usePictureCounts('screenshots', [
    ...(overview?.trailers.map((trailer) => trailer.poster ?? null) ?? []),
    ...(overview?.screenshots.map((shot) => shot.thumb) ?? []),
  ])
  if (!overview) return null
  const items = [
    ...overview.trailers.map((trailer, place) => ({
      kind: 'trailer' as const,
      // As Steam gave it, the same object at every redraw: a new one would start the video again.
      trailer,
      name: trailerName(trailer.name, place),
    })),
    ...overview.screenshots.map((shot) => ({ kind: 'shot' as const, shot })),
  ]
  if (items.length === 0) return null
  const item = items[Math.min(at, items.length - 1)]!
  const go = (next: number) => {
    setAt((next + items.length) % items.length)
    setPlaying(null)
    setStarted(true)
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
          <>
            {item.trailer.poster ? (
              <CachedArtwork
                preview={item.trailer.poster}
                alt=""
                className="sh-ov__image"
                fallback={null}
              />
            ) : null}
            {playing ? (
              <Player
                key={at}
                trailer={item.trailer}
                name={item.name}
                startMuted={playing === 'muted'}
                waiting={!shown}
                onStop={() => setPlaying(null)}
              />
            ) : (
              <>
                <button
                  type="button"
                  className="sh-ov__play"
                  aria-label={`Play ${item.name}`}
                  onClick={() => {
                    setStarted(true)
                    setPlaying('sound')
                  }}
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M8 5v14l11-7z" />
                  </svg>
                </button>
                <span className="sh-ov__label">{item.name}</span>
              </>
            )}
          </>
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
                ? `Trailer: ${entry.name}`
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
