import { useEffect, useId, useRef, type ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { useController } from '@/features/controller/controller-context'
import {
  ACTION_EVENT,
  buttonHint,
  type Action,
} from '@/features/controller/input'
import { focusables } from '@/features/controller/spatial'
import './feedback.css'

export type DialogSize = 'desktop' | 'tv'

/**
 * The shared modal (Batch B). Focus starts on the element marked `data-safe-choice`, Tab stays
 * inside, Esc or the controller's Back cancels, and focus returns to whatever opened it.
 * In TV mode the couch layout already treats an open <dialog> as its focus scope and presses its
 * `[data-couch-back]` element on Back, so the dialog carries a hidden one that cancels.
 */
export function ModalDialog({
  open,
  title,
  description,
  children,
  actions,
  onCancel,
  size = 'desktop',
  layout = 'default',
}: {
  open: boolean
  title: string
  description?: ReactNode
  /** Extra content between the description and the actions. */
  children?: ReactNode
  actions: ReactNode
  onCancel: () => void
  size?: DialogSize
  layout?: 'default' | 'wide' | 'compact'
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const opener = useRef<HTMLElement | null>(null)
  const titleId = useId()
  const descriptionId = useId()

  useEffect(() => {
    const element = dialog.current
    if (!element) return
    if (open && !element.open) {
      opener.current =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null
      element.showModal()
      element.querySelector<HTMLElement>('[data-safe-choice]')?.focus()
    } else if (!open && element.open) {
      element.close()
      if (opener.current?.isConnected) opener.current.focus()
      opener.current = null
    }
  }, [open])

  // Outside TV mode the controller's Back cancels here; inside it, the couch layout presses the
  // hidden [data-couch-back] button instead, so the two never both fire.
  useEffect(() => {
    if (!open) return
    const back = (event: Event) => {
      if ((event as CustomEvent<Action>).detail !== 'back') return
      if (document.querySelector('[data-couch-scope]')) return
      onCancel()
    }
    window.addEventListener(ACTION_EVENT, back)
    return () => window.removeEventListener(ACTION_EVENT, back)
  }, [open, onCancel])

  return (
    <dialog
      ref={dialog}
      className={cn(
        'sh-dialog',
        layout === 'wide' && 'sh-dialog--wide',
        layout === 'compact' && 'sh-dialog--compact',
        size === 'tv' && 'sh-dialog--tv',
      )}
      aria-labelledby={titleId}
      aria-describedby={description ? descriptionId : undefined}
      onCancel={(event) => {
        event.preventDefault()
        onCancel()
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Tab' || event.defaultPrevented) return
        const items = focusables(event.currentTarget)
        if (items.length === 0) return
        const index = items.indexOf(document.activeElement as HTMLElement)
        if (event.shiftKey && index <= 0) {
          event.preventDefault()
          items.at(-1)!.focus()
        } else if (!event.shiftKey && index === items.length - 1) {
          event.preventDefault()
          items[0]!.focus()
        }
      }}
    >
      {open ? (
        <>
          <h2 id={titleId}>{title}</h2>
          {description ? <p id={descriptionId}>{description}</p> : null}
          {children}
          <div className="sh-dialog__actions">{actions}</div>
          {size === 'tv' ? <KeyHints /> : null}
          <button
            type="button"
            hidden
            data-couch-back
            tabIndex={-1}
            onClick={onCancel}
          >
            Cancel
          </button>
        </>
      ) : null}
    </dialog>
  )
}

const glyphs: Record<string, string> = {
  Cross: '✕',
  Circle: '○',
  Square: '□',
  Triangle: '△',
}

/** Select / Cancel hints for the detected controller (D27); keyboard keys when there is none. */
export function KeyHints() {
  const { pads, active, settings } = useController()
  const pad = pads.find((candidate) => candidate.index === active)
  const binding = JSON.parse(settings.bindingsJson) as number[]
  const key = (index: number, keyboard: string) => {
    const name = pad ? buttonHint(pad, index) : keyboard
    return (
      <span className="sh-key">
        <span aria-hidden="true">{glyphs[name] ?? name}</span>
        {glyphs[name] ? <span className="sr-only">{name}</span> : null}
      </span>
    )
  }
  return (
    <div className="sh-key-hints">
      <span>
        {key(binding[0]!, 'Enter')}
        Select
      </span>
      <span>
        {key(binding[1]!, 'Esc')}
        Cancel
      </span>
    </div>
  )
}
