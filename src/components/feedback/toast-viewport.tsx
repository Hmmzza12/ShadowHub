import { useEffect, useRef } from 'react'
import { playSound } from '@/features/sound/engine'
import { riseIn, unlockCard } from '@/features/motion/moments'
import { cn } from '@/lib/utils'
import {
  toasts as appToasts,
  useToasts,
  type Toast,
  type ToastQueue,
} from '@/features/feedback/toast-queue'
import './feedback.css'

/**
 * Where toasts appear: bottom right on desktop, top right and larger in TV mode, never covering
 * the focused tile. A toast stays while it is hovered or focused; Esc dismisses the focused one.
 * The live region announces each toast, so this list is not itself a live region.
 */
export function ToastViewport({
  tv = false,
  queue = appToasts,
  inline = false,
}: {
  tv?: boolean
  queue?: ToastQueue
  /** In normal flow instead of fixed to a corner (design preview). */
  inline?: boolean
}) {
  const items = useToasts(queue)
  if (items.length === 0) return null
  return (
    <ol
      className={cn(
        'sh-toasts',
        tv && 'sh-toasts--tv',
        inline && 'sh-toasts--inline',
      )}
      aria-label="Notifications"
    >
      {items.map((toast) => (
        <ToastItem key={toast.id} toast={toast} queue={queue} tv={tv} />
      ))}
    </ol>
  )
}

function ToastItem({
  toast,
  queue,
  tv,
}: {
  toast: Toast
  queue: ToastQueue
  tv: boolean
}) {
  const card = useRef<HTMLLIElement>(null)
  const star = useRef<HTMLSpanElement>(null)
  const shine = useRef<HTMLSpanElement>(null)
  const achievement = toast.variant === 'achievement'
  useEffect(() => {
    // D54: a toast rises into place; an achievement card slides in, pops its icon and shines once
    // (board 36).
    if (!card.current) return
    if (achievement) void unlockCard(card.current, star.current, shine.current)
    else {
      void riseIn(card.current)
      // D67: a tiny blip (a finished backup has its own two notes).
      if (toast.tone !== 'saves') playSound('toast')
    }
  }, [achievement, toast.tone])
  return (
    <li
      ref={card}
      className={cn('sh-toast', achievement && 'sh-toast--achievement')}
      onMouseEnter={() => queue.hold(toast.id)}
      onMouseLeave={() => queue.release(toast.id)}
      onFocus={() => queue.hold(toast.id)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null))
          queue.release(toast.id)
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation()
          queue.dismiss(toast.id)
        }
      }}
    >
      {achievement ? (
        <>
          <span ref={star} className="sh-toast__star" aria-hidden="true">
            ★
          </span>
          <span ref={shine} className="sh-toast__shine" aria-hidden="true" />
        </>
      ) : (
        <span
          className={cn('sh-dot', toast.tone === 'saves' && 'sh-dot--saves')}
          aria-hidden="true"
        />
      )}
      <div>
        <div className="sh-toast__title">{toast.title}</div>
        {toast.detail ? (
          <div className="sh-toast__detail">{toast.detail}</div>
        ) : null}
      </div>
      {toast.action && toast.duration ? (
        // D66 (20): a thin line shrinks to show how long Undo stays; hovering or focusing pauses it.
        <span
          className="sh-toast__timer"
          aria-hidden="true"
          style={{ animationDuration: `${toast.duration}ms` }}
        />
      ) : null}
      <div className="sh-toast__actions">
        {toast.action ? (
          <button
            type="button"
            className="sh-link-button"
            onClick={() => {
              toast.action?.run()
              queue.dismiss(toast.id)
            }}
          >
            {toast.action.label}
          </button>
        ) : null}
        {tv ? null : (
          <button
            type="button"
            className="sh-icon-button"
            aria-label={`Dismiss: ${toast.title}`}
            onClick={() => queue.dismiss(toast.id)}
          >
            <span aria-hidden="true">✕</span>
          </button>
        )}
      </div>
    </li>
  )
}
