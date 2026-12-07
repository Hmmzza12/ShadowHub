import type { ReactNode } from 'react'
import './empty-card.css'

/**
 * D7: nothing here yet, said once in a centred card: what is missing, one line of why, and the one or
 * two buttons that can fix it. The same card in every theme, on the desktop.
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
  return (
    <div className="sh-empty-card" role="status" aria-label={label}>
      <strong className="sh-empty-card__title">{title}</strong>
      <span className="sh-empty-card__text">{text}</span>
      {children ? (
        <div className="sh-empty-card__actions">{children}</div>
      ) : null}
    </div>
  )
}
