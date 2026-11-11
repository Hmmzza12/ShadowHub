import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import { placeMenu } from './place-menu'
import './menu.css'

/**
 * A small menu: arrow keys move, Esc closes and returns focus to its button. The list is
 * drawn at the top of the page (a portal), so no clipping parent such as the details hero
 * can cut it off, and it flips above its button near the bottom of the window.
 */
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
  /** "end" lines the menu up with the button's right edge, for buttons near the right. */
  align?: 'start' | 'end'
}) {
  const [open, setOpen] = useState(false)
  // Inside a modal dialog the list must stay in the dialog's top layer to be seen.
  const [host, setHost] = useState<HTMLElement | null>(null)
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
  // Placed before the first paint, and again when the window resizes or anything scrolls.
  useLayoutEffect(() => {
    if (!open) return
    const place = () => {
      const menu = list.current
      const anchor = button.current?.getBoundingClientRect()
      if (!menu || !anchor) return
      menu.style.maxHeight = ''
      const spot = placeMenu(
        anchor,
        { width: menu.offsetWidth, height: menu.scrollHeight },
        { width: window.innerWidth, height: window.innerHeight },
        align,
      )
      menu.style.top = `${spot.top}px`
      menu.style.left = `${spot.left}px`
      menu.style.maxHeight = `${spot.maxHeight}px`
      menu.dataset.placement = spot.placement
    }
    place()
    const onScroll = (event: Event) => {
      if (event.target !== list.current) place()
    }
    window.addEventListener('resize', place)
    window.addEventListener('scroll', onScroll, true)
    return () => {
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', onScroll, true)
    }
  }, [open, align])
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
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault()
      items[event.key === 'Home' ? 0 : items.length - 1]?.focus()
    } else if (event.key === 'Tab') {
      // The list lives at the end of the page: put focus back on the button first, so Tab
      // goes on from there as it would without the menu.
      wasOpen.current = false
      button.current?.focus()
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
        onClick={(event) => {
          setHost(event.currentTarget.closest('dialog') ?? document.body)
          setOpen(!open)
        }}
      >
        {trigger}
      </button>
      {open && host
        ? createPortal(
            <div
              ref={list}
              role="menu"
              aria-label={label}
              className="sh-menu"
              onKeyDown={onKeyDown}
            >
              {children(close)}
            </div>,
            host,
          )
        : null}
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
