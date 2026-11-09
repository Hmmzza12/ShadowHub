import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import './menu.css'

/** A small menu: arrow keys move, Esc closes and returns focus to its button. */
export function Menu({
  label,
  trigger,
  triggerClassName,
  children,
  align = 'start',
}: {
  label: string
  trigger: ReactNode
  triggerClassName: string
  children: (close: () => void) => ReactNode
  /** "end" opens the menu towards the left, for buttons near the right edge. */
  align?: 'start' | 'end'
}) {
  const [open, setOpen] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const wasOpen = useRef(false)
  // Closing only changes state; the effect returns focus to the menu's button.
  const close = () => setOpen(false)
  useEffect(() => {
    if (!open) {
      if (wasOpen.current) button.current?.focus()
      wasOpen.current = false
      return
    }
    wasOpen.current = true
    list.current?.querySelector<HTMLElement>('[role^="menuitem"]')?.focus()
    const outside = (event: MouseEvent) => {
      if (
        !list.current?.contains(event.target as Node) &&
        !button.current?.contains(event.target as Node)
      ) {
        wasOpen.current = false
        setOpen(false)
      }
    }
    document.addEventListener('mousedown', outside)
    return () => document.removeEventListener('mousedown', outside)
  }, [open])
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const items = Array.from(
      list.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? [],
    )
    const at = items.indexOf(document.activeElement as HTMLElement)
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close()
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const step = event.key === 'ArrowDown' ? 1 : -1
      items[(at + step + items.length) % items.length]?.focus()
    } else if (event.key === 'Tab') {
      wasOpen.current = false
      setOpen(false)
    }
  }
  return (
    <span className="sh-menu-anchor">
      <button
        ref={button}
        type="button"
        className={triggerClassName}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={label}
        onClick={() => setOpen(!open)}
      >
        {trigger}
      </button>
      {open ? (
        <div
          ref={list}
          role="menu"
          aria-label={label}
          className={align === 'end' ? 'sh-menu sh-menu--end' : 'sh-menu'}
          onKeyDown={onKeyDown}
        >
          {children(close)}
        </div>
      ) : null}
    </span>
  )
}

export function MenuItem({
  children,
  onSelect,
  checked,
}: {
  children: ReactNode
  onSelect: () => void
  checked?: boolean
}) {
  return (
    <button
      type="button"
      role={checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
      aria-checked={checked}
      className="sh-menu__item"
      tabIndex={-1}
      onClick={onSelect}
    >
      {checked === undefined ? null : (
        <span className="sh-menu__check" aria-hidden="true">
          {checked ? '✓' : ''}
        </span>
      )}
      {children}
    </button>
  )
}
