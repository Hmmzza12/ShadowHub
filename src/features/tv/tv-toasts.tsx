import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { playSound } from '@/features/sound/engine'
import {
  toasts,
  useToasts,
  type Toast,
  type ToastKind,
} from '@/features/feedback/toast-queue'
import './tv-toasts.css'

const ICONS: Record<ToastKind, string> = {
  saved: 'M5 12.5l4.2 4.2L19 7',
  backup: 'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6zM8.5 12l2.5 2.5L15.5 10',
  achievement:
    'M8 4h8v5a4 4 0 0 1-8 0zM6 5H3v2a3 3 0 0 0 3 3M18 5h3v2a3 3 0 0 1-3 3M12 13v4M8 21h8',
  rare: 'M8 4h8v5a4 4 0 0 1-8 0zM6 5H3v2a3 3 0 0 0 3 3M18 5h3v2a3 3 0 0 1-3 3M12 13v4M8 21h8',
  controller:
    'M6 8h12a4 4 0 0 1 4 4v3a3 3 0 0 1-5 2l-2-2H9l-2 2a3 3 0 0 1-5-2v-3a4 4 0 0 1 4-4zM8 11v3M6.5 12.5h3M16 12h.01M18 14h.01',
  error: 'M12 6v7M12 17h.01',
}

/** The sound each kind has with its toast. A backup, an achievement and a controller have theirs from where they happen. */
const OWN_SOUND: Partial<Record<ToastKind, 'toast' | 'error'>> = {
  saved: 'toast',
  error: 'error',
}

/** How long a toast takes to leave (the card's own exit, 220 ms). */
const LEAVE_MS = 220

/**
 * Shadow Mode's toasts (design 10): a notice that needs no answer. Bottom right, above the hint bar, 440 px wide, two
 * at most with the newest at the bottom (a third pushes the oldest out early), sliding in from the right. It never
 * takes focus and never blocks the controller; a line at the bottom shrinks over the time it has left.
 */
export function TvToasts() {
  const items = useToasts()
  const shown = useMemo(() => items.slice(-2), [items])
  // A third toast pushes the oldest out early.
  useEffect(() => {
    items.slice(0, -2).forEach((toast) => toasts.dismiss(toast.id))
  }, [items])
  // Each toast has its sound as it arrives.
  const heard = useRef(new Set<number>())
  useEffect(() => {
    for (const toast of shown) {
      if (heard.current.has(toast.id)) continue
      heard.current.add(toast.id)
      const sound = OWN_SOUND[toast.kind]
      if (sound) playSound(sound)
    }
  }, [shown])
  // A toast that goes stays a moment while it leaves to the right.
  const [leaving, setLeaving] = useState<Toast[]>([])
  const before = useRef<readonly Toast[]>([])
  useLayoutEffect(() => {
    const gone = before.current.filter(
      (old) => !shown.some((now) => now.id === old.id),
    )
    before.current = shown
    if (gone.length === 0) return
    setLeaving((now) => [...now, ...gone])
    const timer = window.setTimeout(
      () =>
        setLeaving((now) =>
          now.filter((one) => !gone.some((left) => left.id === one.id)),
        ),
      LEAVE_MS,
    )
    return () => window.clearTimeout(timer)
  }, [shown])
  const all = [
    ...leaving.map((toast) => ({ toast, leaving: true })),
    ...shown.map((toast) => ({ toast, leaving: false })),
  ].sort((a, b) => a.toast.id - b.toast.id)
  if (all.length === 0) return null
  return (
    <ol className="tv-toasts" aria-label="Notifications">
      {all.map(({ toast, leaving: going }) => (
        <li
          key={toast.id}
          className="tv-toast"
          data-kind={toast.kind}
          data-leaving={going || undefined}
        >
          <span className="tv-toast__icon" aria-hidden="true">
            <svg viewBox="0 0 24 24">
              <path d={ICONS[toast.kind]} />
            </svg>
          </span>
          <div>
            <b>{toast.title}</b>
            {toast.detail ? <span>{toast.detail}</span> : null}
          </div>
          <i
            className="tv-toast__time"
            style={{ animationDuration: `${toast.duration ?? 4000}ms` }}
          />
        </li>
      ))}
    </ol>
  )
}
