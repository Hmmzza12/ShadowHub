import type Hls from 'hls.js'
import type { Trailer } from '@/lib/overview-ipc'

/** A trailer is only begun later when this much of it is left, in seconds. */
const WORTH_IT = 12

export interface TrailerOptions {
  /** The tallest picture that is loaded, in lines (1080 for one that fills the screen). */
  maxHeight?: number
  /** Where to begin, in seconds, to go past a rating card and a black screen; a short trailer begins at its start. */
  from?: number
  /** It cannot be played (offline, gone from Steam, not a format this PC plays). */
  onFail?: () => void
}

/**
 * Plays a trailer in `video` and returns how to stop it. A trailer with a plain file (mp4 or webm) plays as it is; one
 * that only has a stream (HLS) is played with hls.js, loaded only then, its work done off the page's own thread.
 * With `maxHeight` the stream comes first, because only a stream can be asked for a smaller picture. Stopping also
 * stops the download.
 */
export function playTrailer(
  video: HTMLVideoElement,
  trailer: Trailer,
  { maxHeight, from = 0, onFail }: TrailerOptions = {},
): () => void {
  let gone = false
  let stream: Hls | null = null
  const fail = () => {
    if (!gone) onFail?.()
  }
  // A refused start is not a failure: stopping a video that is still loading refuses it too.
  const start = () => void video.play()?.catch(() => undefined)
  const tooLarge = () => {
    if (maxHeight && video.videoHeight > maxHeight) fail()
  }
  video.addEventListener('error', fail)
  video.addEventListener('loadedmetadata', tooLarge)
  const longEnough = (seconds: number) => seconds >= from + WORTH_IT
  const skip = () => {
    if (longEnough(video.duration)) video.currentTime = from
  }

  const file = trailer.mp4 ?? trailer.webm
  const source = trailer.hls && (maxHeight || !file) ? trailer.hls : null
  if (source)
    void Promise.all([
      import('hls.js'),
      import('hls.js/dist/hls.worker.js?url'),
    ])
      .then(([{ default: Hls }, worker]) => {
        if (gone) return
        if (!Hls.isSupported()) return fail()
        const hls = new Hls({
          workerPath: worker.default,
          capLevelToPlayerSize: !maxHeight,
          ...(from ? { startPosition: from } : {}),
          // A background is left again after seconds: no minute of it is loaded ahead.
          ...(maxHeight ? { maxBufferLength: 10, maxMaxBufferLength: 20 } : {}),
        })
        stream = hls
        hls.on(Hls.Events.MANIFEST_PARSED, () => {
          if (!maxHeight) return
          const allowed = hls.levels.reduce(
            (best, level, index) =>
              level.height <= maxHeight &&
              level.height >= (hls.levels[best]?.height ?? 0)
                ? index
                : best,
            -1,
          )
          if (allowed === -1 && hls.levels.some((level) => level.height)) fail()
          else hls.autoLevelCapping = allowed
        })
        if (from)
          hls.once(Hls.Events.LEVEL_LOADED, (_event, { details }) => {
            if (!longEnough(details.totalduration)) hls.startLoad(0)
          })
        hls.on(Hls.Events.ERROR, (_event, problem) => {
          if (problem.fatal) fail()
        })
        hls.loadSource(source)
        hls.attachMedia(video)
        start()
      })
      .catch(fail)
  else if (file) {
    if (from) video.addEventListener('loadedmetadata', skip, { once: true })
    video.src = file
    start()
  } else fail()

  return () => {
    gone = true
    video.removeEventListener('error', fail)
    video.removeEventListener('loadedmetadata', tooLarge)
    video.removeEventListener('loadedmetadata', skip)
    stream?.destroy()
    video.pause()
    video.removeAttribute('src')
    video.load()
  }
}
