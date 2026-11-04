import { useId, type ComponentProps, type MouseEvent } from 'react'
import { cn } from '@/lib/utils'
import './feedback.css'

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger'

export interface ButtonProps extends Omit<ComponentProps<'button'>, 'type'> {
  variant?: ButtonVariant
  /** TV mode is couch sized (48 px, TV body text). */
  size?: 'desktop' | 'tv'
  /** While true the button says what it is doing, keeps its width and ignores presses. */
  busy?: boolean
  /** For example "Backing up…" or "Checking…". */
  busyLabel?: string
  type?: 'button' | 'submit'
}

/**
 * Batch B button. Busy sets `aria-busy` and `aria-disabled` but keeps the button focusable; both
 * labels share one grid cell so the width never jumps. The spinner holds still when motion is off.
 */
export function Button({
  variant = 'secondary',
  size = 'desktop',
  busy = false,
  busyLabel,
  className,
  children,
  onClick,
  type = 'button',
  ...rest
}: ButtonProps) {
  const unavailable = busy || rest['aria-disabled'] === true
  return (
    <button
      {...rest}
      type={type}
      className={cn(
        'sh-btn',
        `sh-btn--${variant}`,
        size === 'tv' && 'sh-btn--tv',
        className,
      )}
      aria-busy={busy || undefined}
      aria-disabled={unavailable || undefined}
      onClick={(event: MouseEvent<HTMLButtonElement>) => {
        if (unavailable) {
          event.preventDefault()
          return
        }
        onClick?.(event)
      }}
    >
      <span className="sh-btn__label" aria-hidden={busy || undefined}>
        {children}
      </span>
      {busyLabel === undefined ? null : (
        <span className="sh-btn__busy" aria-hidden={!busy || undefined}>
          <span className="sh-spinner" aria-hidden="true" />
          {busyLabel}
        </span>
      )}
    </button>
  )
}

/**
 * A button that can't be used right now always says why, right next to it. The reason is linked
 * with `aria-describedby`; the button stays focusable so the reason can be found.
 */
export function UnavailableButton({
  reason,
  children,
  size = 'desktop',
  className,
}: {
  reason: string
  children: ComponentProps<'button'>['children']
  size?: 'desktop' | 'tv'
  className?: string
}) {
  const reasonId = useId()
  return (
    <span className={cn('sh-unavailable', className)}>
      <button
        type="button"
        className={cn(
          'sh-btn sh-btn--unavailable',
          size === 'tv' && 'sh-btn--tv',
        )}
        aria-disabled="true"
        aria-describedby={reasonId}
        onClick={(event) => event.preventDefault()}
      >
        <span className="sh-btn__label">{children}</span>
      </button>
      <span id={reasonId} className="sh-why">
        {reason}
      </span>
    </span>
  )
}
