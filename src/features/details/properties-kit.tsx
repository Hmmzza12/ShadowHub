import {
  useEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import { TvKeyboard } from '@/features/tv/tv-keyboard'
import { cn } from '@/lib/utils'
import { useTvWindow } from './properties-context'
import { tvModal } from '@/features/tv/tv-modal-store'

/**
 * The parts Game properties (design 04 v2) is drawn with: a page with a heading, sections with rounded rows, a
 * switch, a dropdown and a field. Every one of them works with the D-pad: a dropdown opens as a list of buttons,
 * and in Shadow Mode a field opens the on-screen keyboard.
 */
export function Pane({
  title,
  description,
  children,
}: {
  title: string
  description?: string
  children: ReactNode
}) {
  return (
    <div className="sh-pw__page">
      <h3 className="sh-pw__ph">{title}</h3>
      {description ? <p className="sh-pw__pd">{description}</p> : null}
      {children}
    </div>
  )
}

export function Section({
  children,
  className,
  label,
}: {
  children: ReactNode
  className?: string
  label?: string
}) {
  return (
    <section className={cn('sh-pw__sec', className)} aria-label={label}>
      {children}
    </section>
  )
}

export function Row({
  title,
  hint,
  danger,
  children,
}: {
  title: ReactNode
  hint?: ReactNode
  danger?: boolean
  children?: ReactNode
}) {
  return (
    <div className="sh-pw__row">
      <div className="sh-pw__rt">
        <div className={cn('sh-pw__t', danger && 'is-danger')}>{title}</div>
        {hint ? <div className="sh-pw__d">{hint}</div> : null}
      </div>
      {children ? <div className="sh-pw__r">{children}</div> : null}
    </div>
  )
}

export function Btn({
  tone,
  className,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  tone?: 'primary' | 'danger'
}) {
  return (
    <button
      type="button"
      className={cn('sh-pw__btn', tone && `sh-pw__btn--${tone}`, className)}
      {...props}
    />
  )
}

/** An on / off switch; a button, so it takes focus and Enter like everything else. */
export function Toggle({
  on,
  onChange,
  label,
  disabled,
}: {
  on: boolean
  onChange: (on: boolean) => void
  label: string
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      className="sh-pw__tg"
      disabled={disabled}
      onClick={() => onChange(!on)}
    />
  )
}

export interface Option {
  value: string
  label: string
  /** Shown, but can't be chosen. */
  disabled?: boolean
}

/** A dropdown whose list is made of buttons, so Up, Down and Enter (or the D-pad and A) choose from it. */
export function Dropdown({
  label,
  value,
  options,
  onChange,
  disabled,
}: {
  label: string
  value: string
  options: Option[]
  onChange: (value: string) => void
  disabled?: boolean
}) {
  const tv = useTvWindow()
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const current = options.find((option) => option.value === value)
  useEffect(() => {
    if (open)
      (
        box.current?.querySelector<HTMLElement>('[aria-selected="true"]') ??
        box.current?.querySelector<HTMLElement>('[role="option"]:enabled')
      )?.focus()
  }, [open])
  const move = (event: KeyboardEvent) => {
    if (!open) return
    if (event.key === 'Escape') {
      // Closes the list only, not what it is in.
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
      trigger.current?.focus()
      return
    }
    const items = [
      ...(box.current?.querySelectorAll<HTMLElement>(
        '[role="option"]:enabled',
      ) ?? []),
    ]
    const at = items.indexOf(document.activeElement as HTMLElement)
    const step =
      event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
    let next: HTMLElement | undefined
    if (step) next = items[Math.min(items.length - 1, Math.max(0, at + step))]
    else if (event.key === 'Home') next = items[0]
    else if (event.key === 'End') next = items.at(-1)
    else if (/^[\p{L}\p{N}]$/u.test(event.key) && !event.ctrlKey) {
      // A letter goes to the next choice that starts with it, as in Windows' own lists.
      const letter = event.key.toLowerCase()
      next = [...items.slice(at + 1), ...items.slice(0, at + 1)].find((item) =>
        item.textContent?.trim().toLowerCase().startsWith(letter),
      )
    } else return
    event.preventDefault()
    next?.focus()
  }
  return (
    <div
      className="sh-pw__dd"
      ref={box}
      onKeyDown={move}
      onBlur={(event) => {
        if (!box.current?.contains(event.relatedTarget as Node | null))
          setOpen(false)
      }}
    >
      <button
        type="button"
        ref={trigger}
        className="sh-pw__dd-button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={label}
        disabled={disabled}
        onClick={() => {
          if (!tv) return setOpen(!open)
          // Shadow Mode has no small dropdown: the choices are a list in a modal.
          void tvModal
            .pick({
              title: label,
              options: options
                .filter((option) => !option.disabled)
                .map((option) => ({
                  id: option.value,
                  label: option.label,
                })),
              selected: value,
            })
            .then((picked) => {
              trigger.current?.focus()
              if (picked !== null && picked !== value) onChange(picked)
            })
        }}
      >
        <span>{current?.label ?? '—'}</span>
      </button>
      {open ? (
        <div
          className="sh-pw__list"
          role="listbox"
          data-nav="vertical"
          aria-label={label}
        >
          {options.map((option) => (
            <button
              key={option.value}
              type="button"
              role="option"
              aria-selected={option.value === value}
              disabled={option.disabled}
              className="sh-pw__option"
              onClick={() => {
                setOpen(false)
                trigger.current?.focus()
                if (option.value !== value) onChange(option.value)
              }}
            >
              {option.label}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  )
}

/**
 * A text field that saves when it is left (or Enter is pressed). In Shadow Mode it is a button that opens the
 * on-screen keyboard, because a pad cannot type into a box.
 */
export function Field({
  label,
  value,
  onCommit,
  mono,
  placeholder,
  disabled,
  maxLength = 512,
}: {
  label: string
  value: string
  onCommit: (value: string) => void
  mono?: boolean
  placeholder?: string
  disabled?: boolean
  maxLength?: number
}) {
  const tv = useTvWindow()
  const [draft, setDraft] = useState<string | null>(null)
  const [typing, setTyping] = useState(false)
  const opener = useRef<HTMLButtonElement>(null)
  const keyboard = useRef<HTMLDivElement>(null)
  const shown = draft ?? value
  const commit = (text: string) => {
    setDraft(null)
    if (text.trim() !== value) onCommit(text.trim())
  }
  useEffect(() => {
    if (typing)
      keyboard.current
        ?.querySelector<HTMLElement>('[data-focus-default]')
        ?.focus()
  }, [typing])
  if (!tv)
    return (
      <input
        className={cn('sh-pw__inp', mono && 'is-mono')}
        aria-label={label}
        value={shown}
        maxLength={maxLength}
        placeholder={placeholder}
        disabled={disabled}
        spellCheck={false}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => {
          if (draft !== null) commit(draft)
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur()
        }}
      />
    )
  return (
    <>
      <button
        type="button"
        ref={opener}
        className={cn('sh-pw__inp', 'is-button', mono && 'is-mono')}
        aria-label={label}
        disabled={disabled}
        onClick={() => {
          setDraft(value)
          setTyping(true)
        }}
      >
        {value || <span className="sh-pw__placeholder">{placeholder}</span>}
      </button>
      {typing ? (
        <div className="sh-pw__kb" ref={keyboard}>
          <TvKeyboard
            label={label}
            value={shown}
            onChange={(text) => setDraft(text.slice(0, maxLength))}
            onDone={() => {
              commit(shown)
              setTyping(false)
              opener.current?.focus()
            }}
          />
        </div>
      ) : null}
    </>
  )
}
