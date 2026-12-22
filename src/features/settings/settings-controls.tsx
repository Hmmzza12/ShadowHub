import {
  useId,
  useLayoutEffect,
  useRef,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import { glidePill, rectOfElement } from '@/features/motion/pack-1'
import { Dropdown, type Option } from '@/features/details/properties-kit'
import { cn } from '@/lib/utils'
import '@/features/details/properties-dialog.css'
import './settings.css'

/** A group of rows under an uppercase label (Batch E `.sec`). */
export function SettingsSection({
  title,
  children,
  plain = false,
}: {
  title: string
  children: ReactNode
  /** Content without the raised group card (theme cards, buttons under a list). */
  plain?: boolean
}) {
  const id = useId()
  return (
    <section className="sh-set-sec" aria-labelledby={id}>
      <h2 className="sh-set-sec__label" id={id}>
        {title}
      </h2>
      {plain ? children : <div className="sh-set-grp">{children}</div>}
    </section>
  )
}

/** One setting: title and plain description on the left, its control on the right. */
export function SettingRow({
  title,
  description,
  children,
  stacked = false,
  id,
  icon,
  extra,
}: {
  title: ReactNode
  description?: ReactNode
  children?: ReactNode
  /** The control goes under the text (layout pickers). */
  stacked?: boolean
  /** Lets a control point at the row's title and description. */
  id?: string
  /** A small square before the text (a source's mark or letters). */
  icon?: ReactNode
  /** A full-width part under the row (an inline form, a list). */
  extra?: ReactNode
}) {
  return (
    <div
      className={cn(
        'sh-set-row',
        stacked && 'sh-set-row--stacked',
        extra != null && 'sh-set-row--extra',
        icon != null && 'sh-set-row--icon',
      )}
    >
      {icon != null ? (
        <span className="sh-set-row__icon" aria-hidden="true">
          {icon}
        </span>
      ) : null}
      <div className="sh-set-row__text">
        <div className="sh-set-row__title" id={id ? `${id}-title` : undefined}>
          {title}
        </div>
        {description ? (
          <div className="sh-set-row__desc" id={id ? `${id}-desc` : undefined}>
            {description}
          </div>
        ) : null}
      </div>
      {children}
      {extra != null ? <div className="sh-set-row__extra">{extra}</div> : null}
    </div>
  )
}

/** Buttons and chips at the end of a row, kept together. */
export function RowActions({ children }: { children: ReactNode }) {
  return <div className="sh-set-row__actions">{children}</div>
}

/** A switch with its state in words beside it (never colour only). */
export function Toggle({
  label,
  checked,
  onChange,
  disabled = false,
  describedBy,
}: {
  label: string
  checked: boolean
  onChange: (checked: boolean) => void
  disabled?: boolean
  describedBy?: string
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      aria-describedby={describedBy}
      disabled={disabled}
      className="sh-toggle"
      onClick={() => onChange(!checked)}
    >
      <span className="sh-toggle__word" aria-hidden="true">
        {checked ? 'On' : 'Off'}
      </span>
      <span
        className={cn('sh-toggle__track', checked && 'sh-toggle__track--on')}
        aria-hidden="true"
      />
    </button>
  )
}

/** One choice from a list, in a form: the app's own dropdown under its label (never Windows' native list). */
export function SelectField({
  label,
  value,
  options,
  onChange,
  disabled,
  hint,
}: {
  label: string
  value: string
  options: Option[]
  onChange: (value: string) => void
  disabled?: boolean
  hint?: ReactNode
}) {
  return (
    <div className="sh-field sh-set-select">
      <span className="sh-set-select__label">{label}</span>
      <Dropdown
        label={label}
        value={value}
        options={options}
        onChange={onChange}
        disabled={disabled}
      />
      {hint ? <span className="sh-set-select__hint">{hint}</span> : null}
    </div>
  )
}

/** A sentence to agree to, with its switch: approving folders, "the game is closed". */
export function ConsentRow({
  children,
  label,
  checked,
  onChange,
  disabled,
}: {
  children?: ReactNode
  label: string
  checked: boolean
  onChange: (checked: boolean) => void
  disabled?: boolean
}) {
  return (
    <div className="sh-set-consent">
      <span>{children ?? label}</span>
      <Toggle
        label={label}
        checked={checked}
        onChange={onChange}
        disabled={disabled}
      />
    </div>
  )
}

/** Two to four choices (Batch E `.seg`): a radio group, arrow keys move and choose. */
export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
  disabled = false,
}: {
  label: string
  value: T
  options: readonly (readonly [T, string])[]
  onChange: (value: T) => void
  disabled?: boolean
}) {
  const group = useRef<HTMLDivElement>(null)
  // D66 (16): the chosen option's highlight glides from the old choice to the new one (260 ms).
  const chosen = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    const box = group.current
    const now = box?.querySelector<HTMLElement>('[aria-checked="true"]') ?? null
    const was = chosen.current
    if (box && now && was && was !== now && was.isConnected)
      void glidePill(box, rectOfElement(was), rectOfElement(now), now)
    chosen.current = now
  }, [value])
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step =
      event.key === 'ArrowRight' || event.key === 'ArrowDown'
        ? 1
        : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
          ? -1
          : 0
    if (!step) return
    event.preventDefault()
    const at = options.findIndex(([id]) => id === value)
    const next = options[(at + step + options.length) % options.length]!
    onChange(next[0])
    requestAnimationFrame(() =>
      group.current
        ?.querySelector<HTMLElement>('[aria-checked="true"]')
        ?.focus(),
    )
  }
  return (
    <div
      ref={group}
      role="radiogroup"
      aria-label={label}
      className="sh-seg"
      onKeyDown={onKeyDown}
    >
      {options.map(([id, text]) => (
        <button
          key={id}
          type="button"
          role="radio"
          aria-checked={id === value}
          tabIndex={id === value ? 0 : -1}
          disabled={disabled}
          className="sh-seg__option"
          onClick={() => onChange(id)}
        >
          {text}
        </button>
      ))}
    </div>
  )
}

/**
 * The look of `Segmented` for choices that open something (an image, a game): plain buttons, so an arrow
 * key never opens a dialog, and the chosen one can be pressed again to pick another.
 */
export function PickGroup<T extends string>({
  label,
  value,
  options,
  onPick,
}: {
  label: string
  value: T
  options: readonly (readonly [T, string])[]
  onPick: (value: T) => void
}) {
  return (
    <div role="group" aria-label={label} className="sh-seg">
      {options.map(([id, text]) => (
        <button
          key={id}
          type="button"
          aria-pressed={id === value}
          className="sh-seg__option"
          onClick={() => onPick(id)}
        >
          {text}
        </button>
      ))}
    </div>
  )
}

/** A range with its value in words beside it. */
export function Slider({
  label,
  value,
  min,
  max,
  step = 1,
  format,
  onChange,
  disabled = false,
}: {
  label: string
  value: number
  min: number
  max: number
  step?: number
  format: (value: number) => string
  onChange: (value: number) => void
  disabled?: boolean
}) {
  const fill = ((value - min) / (max - min)) * 100
  return (
    <div className="sh-slider">
      <input
        type="range"
        aria-label={label}
        aria-valuetext={format(value)}
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        style={{ '--sh-slider-fill': `${fill}%` } as CSSProperties}
        onChange={(event) => onChange(Number(event.currentTarget.value))}
      />
      <span className="sh-slider__value" aria-hidden="true">
        {format(value)}
      </span>
    </div>
  )
}

/** Small uppercase chip ("IN USE", "default"). */
export function Chip({
  children,
  accent = false,
  tone,
}: {
  children: ReactNode
  accent?: boolean
  /** ok: lime (connected, synced, added); info: ice (built in, found, uploading); warn: amber. */
  tone?: 'ok' | 'info' | 'warn'
}) {
  return (
    <span
      className={cn(
        'sh-set-chip',
        (accent || tone === 'ok') && 'sh-set-chip--accent',
        tone === 'info' && 'sh-set-chip--info',
        tone === 'warn' && 'sh-set-chip--warn',
      )}
    >
      {children}
    </span>
  )
}
