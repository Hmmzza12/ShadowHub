import { useEffect, useRef, useState } from 'react'
import type { LaunchStyle } from '@/lib/launch-ipc'
import { HexFold } from './hex-fold'
import { useLaunchCovers } from './launch-kit'
import { Stage } from './launch-parts'
import { StarWarp } from './star-warp'
import './launch.css'

const READY = Promise.resolve()
const NOTHING = () => {}

/**
 * A launch animation played in a small 16:9 frame (Settings, Shadow Mode's settings and the lab): the chosen style,
 * with your own covers, over and over; with "Off" the frame says so. It makes no sound and never waits for Home.
 */
export function LaunchPreview({
  style,
  tv = false,
}: {
  style: LaunchStyle
  tv?: boolean
}) {
  const { covers, settled } = useLaunchCovers()
  const [round, setRound] = useState(0)
  const className = tv ? 'sh-lpv sh-lpv--tv' : 'sh-lpv'
  if (style === 'off')
    return (
      <div
        className={`${className} sh-lpv--off`}
        role="img"
        aria-label="No launch animation"
      >
        <span>No launch animation</span>
      </div>
    )
  const Splash = style === 'warp' ? StarWarp : HexFold
  if (!settled)
    return (
      <div
        className={className}
        role="img"
        aria-label="A preview of the launch animation"
      />
    )
  return (
    <div
      className={className}
      role="img"
      aria-label="A preview of the launch animation"
    >
      <Stage>
        <Splash
          key={`${style}-${round}`}
          covers={covers}
          perf={false}
          ready={READY}
          sound={NOTHING}
          preview
          onDone={() =>
            window.setTimeout(() => setRound((now) => now + 1), 900)
          }
        />
      </Stage>
    </div>
  )
}

/** The preview over the whole screen (Settings › Appearance › "Full screen preview"). Esc or the button closes it. */
export function LaunchPreviewFull({
  style,
  onClose,
}: {
  style: LaunchStyle
  onClose: () => void
}) {
  const close = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    close.current?.focus()
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      onClose()
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [onClose])
  return (
    <div
      className="sh-lpv-full"
      role="dialog"
      aria-modal="true"
      aria-label="Launch animation preview"
    >
      <LaunchPreview style={style} />
      <button
        ref={close}
        type="button"
        className="sh-lpv-full__x"
        onClick={onClose}
      >
        Close · Esc
      </button>
    </div>
  )
}
