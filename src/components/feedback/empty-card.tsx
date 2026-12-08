import { useEffect, useRef, type ReactNode } from 'react'
import { drawEmptyIcon } from '@/features/motion/pack-2'
import './empty-card.css'

/**
 * D7: nothing here yet, said once in a centred card: what is missing, one line of why, and the one or
 * two buttons that can fix it. The same card in every theme, on the desktop.
 *
 * D66 (19): the small line drawing above it draws itself once (700 ms) and then the text and the
 * buttons fade up. It is calm: one play when the card appears, nothing after.
 */
export function EmptyCard({
  title,
  text,
  children,
  label,
}: {
  title: string
  text: string
  /** The buttons, if any. */
  children?: ReactNode
  label?: string
}) {
  const card = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const element = card.current
    if (!element) return
    drawEmptyIcon(
      element.querySelectorAll<SVGGeometryElement>('.sh-empty-card__draw'),
      element.querySelectorAll<HTMLElement>(
        '.sh-empty-card__title, .sh-empty-card__text, .sh-empty-card__actions',
      ),
    )
  }, [])
  return (
    <div className="sh-empty-card" role="status" aria-label={label} ref={card}>
      <svg
        className="sh-empty-card__icon"
        width="40"
        height="40"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path
          className="sh-empty-card__draw"
          d="M4 8l8-4 8 4v8l-8 4-8-4z M4 8l8 4 8-4 M12 12v8"
        />
      </svg>
      <strong className="sh-empty-card__title">{title}</strong>
      <span className="sh-empty-card__text">{text}</span>
      {children ? (
        <div className="sh-empty-card__actions">{children}</div>
      ) : null}
    </div>
  )
}
