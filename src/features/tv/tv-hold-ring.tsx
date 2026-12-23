import { useEffect, useRef } from 'react'
import { fillHoldRing, releaseHoldRing } from '@/features/motion/pack-2'
import { useActionKeys } from '@/components/controller/action-keys'
import { applyFinalState } from '@/features/motion/motion'

export type HoldRingState = 'idle' | 'fill' | 'cancel' | 'done'

/**
 * D66 (15): holding ≡ fills a ring while the hold lasts; when it is full the power menu opens, and
 * when it is let go early the ring runs back. Only drawn while a hold is going on (and not at all
 * with motion off); a quick tap for the quick menu shows nothing, because it is faded in late.
 */
export function HoldRing({
  state,
  ms,
  onIdle,
}: {
  state: HoldRingState
  ms: number
  onIdle: () => void
}) {
  const { pad } = useActionKeys()
  const circle = useRef<SVGCircleElement>(null)
  useEffect(() => {
    const ring = circle.current
    if (!ring) return
    if (state === 'fill') fillHoldRing(ring, ms)
    else if (state === 'cancel') void releaseHoldRing(ring).then(() => onIdle())
    else if (state === 'done') {
      applyFinalState(ring, { strokeDashoffset: 226 })
      onIdle()
    }
    // The effect follows the state alone.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state])
  return (
    <svg
      className="tv-holdring"
      data-state={state}
      width="80"
      height="80"
      viewBox="0 0 80 80"
      aria-hidden="true"
    >
      <circle className="tv-holdring__track" cx="40" cy="40" r="36" />
      <circle
        ref={circle}
        className="tv-holdring__fill"
        cx="40"
        cy="40"
        r="36"
        strokeDasharray="226"
        strokeDashoffset="226"
      />
      <text x="40" y="49" textAnchor="middle" className="tv-holdring__glyph">
        {pad ? '≡' : 'M'}
      </text>
    </svg>
  )
}
