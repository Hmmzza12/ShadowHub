import { useEffect, useRef, useState } from 'react'
import { playSound } from '@/features/sound/engine'
import { Icon } from '@/components/icons'
import { useController } from '@/features/controller/controller-context'
import { padBack, padGone } from '@/features/motion/pack-3'

/**
 * D66 (36): if the pad goes away while TV mode is open, the hint bar folds away and a small card says
 * so ("Press any button to reconnect"; the keyboard works meanwhile). It leaves after a while or the
 * moment the pad is back. Nothing here runs unless a pad that was in use disappears.
 */
export function PadGoneCard() {
  const { active } = useController()
  const had = useRef(active !== null)
  const [gone, setGone] = useState(false)
  const card = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (active !== null) {
      had.current = true
      if (gone) {
        const hints = document.querySelectorAll<HTMLElement>('.tv-hint')
        if (card.current) void padBack(hints, card.current)
        const timer = window.setTimeout(() => setGone(false), 280)
        return () => window.clearTimeout(timer)
      }
    } else if (had.current && !gone) setGone(true)
    // The state machine follows the pad's presence alone.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active])
  useEffect(() => {
    if (!gone || !card.current) return
    playSound('disconnected')
    padGone(document.querySelectorAll<HTMLElement>('.tv-hint'), card.current)
    // It leaves after about two seconds, the pad back or not.
    const timer = window.setTimeout(() => {
      if (card.current)
        void padBack(
          document.querySelectorAll<HTMLElement>('.tv-hint'),
          card.current,
        )
      window.setTimeout(() => setGone(false), 280)
    }, 2400)
    return () => window.clearTimeout(timer)
  }, [gone])
  if (!gone) return null
  return (
    <div className="tv-padgone" ref={card} role="status">
      <span aria-hidden="true">
        <Icon name="pad" size={28} />
      </span>
      <div>
        <b>Controller disconnected</b>
        <span>
          Press any button to reconnect. The keyboard works meanwhile.
        </span>
      </div>
    </div>
  )
}
