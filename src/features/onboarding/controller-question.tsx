import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/feedback/button'
import { ACTION_EVENT, type Action } from '@/features/controller/input'
import { motionAllowed } from '@/features/motion/motion'

/** The connected pad's name, without the browser's vendor details. */
function padName() {
  const pad = [...(navigator.getGamepads?.() ?? [])].find((p) => p?.connected)
  return pad ? pad.id.replace(/\s*\(.*$/, '').trim() || 'A controller' : null
}

/**
 * G4b: "Do you play with a controller?" over Make it yours. Yes makes TV mode the start-up
 * choice; Not now (Esc or B) keeps the desktop. Motion (ObsidianPremium.html, about 450 ms):
 * the backdrop fades in, the card rises on a spring, the pad's buttons pulse in order, focus
 * settles on Yes. With reduced motion or performance mode the card simply appears.
 */
export function ControllerQuestion({
  onYes,
  onNotNow,
}: {
  onYes: () => void
  onNotNow: () => void
}) {
  const backdrop = useRef<HTMLDivElement>(null)
  const card = useRef<HTMLDivElement>(null)
  const yes = useRef<HTMLButtonElement>(null)
  const [pad, setPad] = useState(padName)

  useEffect(() => {
    const connected = () => setPad(padName())
    window.addEventListener('gamepadconnected', connected)
    window.addEventListener('gamepaddisconnected', connected)
    return () => {
      window.removeEventListener('gamepadconnected', connected)
      window.removeEventListener('gamepaddisconnected', connected)
    }
  }, [])

  useEffect(() => {
    const focusYes = () => yes.current?.focus()
    if (!motionAllowed() || !backdrop.current || !card.current) {
      focusYes()
      return
    }
    let cancelled = false
    const settle = window.setTimeout(focusYes, 420)
    void import('animejs').then(({ animate, spring, stagger }) => {
      if (cancelled || !backdrop.current || !card.current) return
      animate(backdrop.current, {
        opacity: [0, 1],
        duration: 180,
        ease: 'out(2)',
      })
      animate(card.current, {
        translateY: [24, 0],
        scale: [0.94, 1],
        opacity: [0, 1],
        delay: 60,
        ease: spring({ mass: 1, stiffness: 140, damping: 14 }),
      })
      animate(card.current.querySelectorAll('.sh-cq__key'), {
        scale: [1, 1.18, 1],
        opacity: [0.55, 1, 0.75],
        duration: 260,
        delay: stagger(60, { start: 200 }),
        ease: 'out(2)',
      })
    })
    return () => {
      cancelled = true
      window.clearTimeout(settle)
    }
  }, [])

  // Esc or B: Not now. A on the pad: Yes.
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        onNotNow()
      }
    }
    const action = (event: Event) => {
      const value = (event as CustomEvent<Action>).detail
      if (value === 'back') {
        event.stopImmediatePropagation()
        onNotNow()
      } else if (value === 'confirm') onYes()
    }
    window.addEventListener('keydown', key, true)
    window.addEventListener(ACTION_EVENT, action, true)
    return () => {
      window.removeEventListener('keydown', key, true)
      window.removeEventListener(ACTION_EVENT, action, true)
    }
  }, [onYes, onNotNow])

  return (
    <div className="sh-cq" ref={backdrop}>
      <div
        className="sh-cq__card"
        ref={card}
        role="dialog"
        aria-modal="true"
        aria-labelledby="cq-title"
        aria-describedby="cq-desc"
      >
        <span className="sh-cq__pad" aria-hidden="true">
          <i className="sh-cq__key">△</i>
          <i className="sh-cq__key">○</i>
          <i className="sh-cq__key">✕</i>
          <i className="sh-cq__key">□</i>
        </span>
        <h2 id="cq-title" className="sh-cq__t">
          Do you play with a controller?
        </h2>
        <p id="cq-desc" className="sh-cq__d">
          Shadow Mode is the big-screen mode for your TV and controller: big
          art, simple menus, and everything works from the couch.
        </p>
        <p className="sh-cq__found" role="status">
          {pad
            ? `${pad} connected`
            : 'No controller found yet: plug one in or press a button'}
        </p>
        <span className="sh-cq__actions">
          <Button ref={yes} variant="primary" onClick={onYes}>
            Yes, open in Shadow Mode
          </Button>
          <Button variant="ghost" onClick={onNotNow}>
            Not now, stay on desktop
          </Button>
        </span>
        <p className="sh-cq__note">
          Switch any time with the Shadow Mode button, F11, or ≡ on your
          controller.
        </p>
      </div>
    </div>
  )
}
