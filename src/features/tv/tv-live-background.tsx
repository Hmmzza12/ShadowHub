import { useCallback, useEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useController } from '@/features/controller/controller-context'
import {
  ACTION_EVENT,
  isDirection,
  type Action,
} from '@/features/controller/input'
import { useTrailerConditions } from '@/features/trailers/trailer-conditions'
import { playTrailer } from '@/features/trailers/trailer-video'
import { overviewIpc, type Trailer } from '@/lib/overview-ipc'
import './tv-live-background.css'

/**
 * How long a game keeps the focus before anything is asked for: longer than the pause before a held direction repeats
 * (360 ms on a controller, half a second on a keyboard), so a game that is only passed never gets there.
 */
export const REST = 650
/** When the trailer begins to fade in; it is plainly there a quarter of a second later. */
export const REVEAL = 1400
/** Past the rating card and the black screen most trailers open with, in seconds. */
const OPENING = 8
/** A trailer that has not started by then stays away: the picture is enough. */
const TOO_SLOW = 8000
/** The largest picture that is loaded: never 4K. */
const MAX_HEIGHT = 1080

/**
 * The trailer behind a game in Shadow Mode: after a moment on a game it fades in over the picture, without sound,
 * past its opening, and plays once. Going to another game takes it away at once. Whatever is missing (no trailer, offline, slow, Reduce
 * motion, a game running, the window hidden, the setting off), the picture stays and nothing is said.
 *
 * Nothing is asked for or loaded before the game has kept the focus for a while with no direction held, so moving
 * along a row costs a timer and no more.
 */
export function TvLiveBackground({ gameId }: { gameId: string | undefined }) {
  const { settings } = useController()
  const { mayStart, shown } = useTrailerConditions()
  const stillFor = useStillFor()
  if (!gameId || !settings.backgroundTrailers || !mayStart || !shown)
    return null
  return <Live key={gameId} gameId={gameId} stillFor={stillFor} />
}

/** How long ago the last direction was given, on the keyboard or a controller; nothing while a key is still down. */
function useStillFor() {
  const last = useRef({ at: -Infinity, down: false })
  useEffect(() => {
    const move = (down: boolean) => {
      last.current = { at: performance.now(), down }
    }
    const key = (event: KeyboardEvent) => {
      if (event.key.startsWith('Arrow')) move(event.type === 'keydown')
    }
    const pad = (event: Event) => {
      if (isDirection((event as CustomEvent<Action>).detail)) move(false)
    }
    const away = () => {
      last.current.down = false
    }
    window.addEventListener('keydown', key, true)
    window.addEventListener('keyup', key, true)
    window.addEventListener(ACTION_EVENT, pad)
    window.addEventListener('blur', away)
    return () => {
      window.removeEventListener('keydown', key, true)
      window.removeEventListener('keyup', key, true)
      window.removeEventListener(ACTION_EVENT, pad)
      window.removeEventListener('blur', away)
    }
  }, [])
  return useCallback(
    () => (last.current.down ? 0 : performance.now() - last.current.at),
    [],
  )
}

function Live({
  gameId,
  stillFor,
}: {
  gameId: string
  stillFor: () => number
}) {
  const client = useQueryClient()
  const [trailer, setTrailer] = useState<Trailer | null>(null)
  const [due, setDue] = useState(false)
  useEffect(() => {
    let gone = false
    let timer: ReturnType<typeof setTimeout>
    const rested = () => {
      const left = REST - stillFor()
      if (left > 0) {
        timer = setTimeout(rested, Math.min(left, 100))
        return
      }
      timer = setTimeout(() => setDue(true), REVEAL - REST)
      client
        .fetchQuery({
          queryKey: ['overview', gameId],
          queryFn: () => overviewIpc.get(gameId),
          staleTime: 10 * 60_000,
          retry: false,
        })
        .then((overview) => {
          if (!gone) setTrailer(overview?.trailers[0] ?? null)
        })
        .catch(() => undefined)
    }
    timer = setTimeout(rested, REST)
    return () => {
      gone = true
      clearTimeout(timer)
    }
  }, [client, gameId, stillFor])
  return trailer ? (
    <Film trailer={trailer} due={due} onOver={() => setTrailer(null)} />
  ) : null
}

function Film({
  trailer,
  due,
  onOver,
}: {
  trailer: Trailer
  due: boolean
  onOver: () => void
}) {
  const video = useRef<HTMLVideoElement>(null)
  const [moving, setMoving] = useState(false)
  const over = useRef(onOver)
  useEffect(() => {
    over.current = onOver
  })
  useEffect(() => {
    const element = video.current
    if (!element) return
    element.muted = true
    const slow = setTimeout(() => over.current(), TOO_SLOW)
    const started = () => clearTimeout(slow)
    element.addEventListener('playing', started, { once: true })
    const stop = playTrailer(element, trailer, {
      maxHeight: MAX_HEIGHT,
      from: OPENING,
      onFail: () => over.current(),
    })
    return () => {
      clearTimeout(slow)
      element.removeEventListener('playing', started)
      stop()
    }
  }, [trailer])
  return (
    <div className="tv-live" data-moving={(moving && due) || undefined}>
      <video
        ref={video}
        className="tv-live__video"
        muted
        playsInline
        disablePictureInPicture
        tabIndex={-1}
        onPlaying={() => setMoving(true)}
        onEnded={onOver}
      />
    </div>
  )
}
