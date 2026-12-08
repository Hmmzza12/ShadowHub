import { useEffect, useRef } from 'react'
import { playSound } from '@/features/sound/engine'
import { shakeField } from '@/features/motion/pack-3'
import { cn } from '@/lib/utils'
import type { FieldState } from '@/features/feedback/fields'
import './feedback.css'

/**
 * A labelled input with its inline message (Batch B). Pair with `useFormFields`: the error shows
 * after the user leaves the field, the input is `aria-invalid` and linked to the message.
 */
export function FormField({
  label,
  field,
  saved,
  type = 'text',
  autoComplete,
}: {
  label: string
  field: FieldState
  /** A short confirmation such as "Saved", shown when there is no error. */
  saved?: string
  type?: 'text' | 'email'
  autoComplete?: string
}) {
  const { ref, ...inputProps } = field.inputProps
  // D66 (28): a wrong value shakes the field once, when the error first shows.
  const box = useRef<HTMLDivElement>(null)
  const hadError = useRef(false)
  const input = box
  useEffect(() => {
    const shown = !!field.error
    if (shown && !hadError.current) {
      const target = input.current?.querySelector<HTMLElement>('input')
      if (target) void shakeField(target)
      playSound('error')
    }
    hadError.current = shown
  }, [field.error, input])
  return (
    <div className="sh-field" ref={box}>
      <label htmlFor={inputProps.id}>{label}</label>
      <input
        {...inputProps}
        ref={ref}
        type={type}
        autoComplete={autoComplete}
        className={cn('sh-input', !field.error && saved && 'sh-input--saved')}
      />
      {field.error ? (
        <p
          id={field.messageId}
          className="sh-field__message sh-field__message--error"
        >
          <span aria-hidden="true">●</span> {field.error}
        </p>
      ) : saved ? (
        <p className="sh-field__message sh-field__message--saved">
          <span aria-hidden="true">●</span> {saved}
        </p>
      ) : null}
    </div>
  )
}
