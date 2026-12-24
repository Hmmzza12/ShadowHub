import { scaleIn } from '@/features/motion/moments'
import { useEffect, useId, useRef, type ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { useController } from '@/features/controller/controller-context'
import { buttonHint } from '@/features/controller/input'
import { hintGlyphs, useHintStyle } from '@/features/controller/hint-style'
import { buttonRole } from '@/features/controller/pad-info'
import { PadKey } from '@/components/controller/pad-key'
import { focusables } from '@/features/controller/spatial'
import './feedback.css'

export type DialogSize = 'desktop' | 'tv'

/**
 * The shared modal (Batch B). Focus starts on the element marked `data-safe-choice`, Tab stays
 * inside, Esc or the controller's Back cancels, and focus returns to whatever opened it.
 * On Back, the TV layout and the desktop's `desktopBack` both press the topmost dialog's hidden
 * `[data-couch-back]` button, so only one dialog closes per press.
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
      void scaleIn(element)
    } else if (!open && element.open) {
      element.close()
      if (opener.current?.isConnected) opener.current.focus()
      opener.current = null
    }
  }, [open])

  // A question that is taken away while it is open gives the focus back too.
  useEffect(
    () => () => {
      if (opener.current?.isConnected) opener.current.focus()
    },
    [],
  )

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

/** Select / Cancel hints for the detected controller (D27); keyboard keys when there is none. */
export function KeyHints() {
  const { pads, active, settings } = useController()
  const style = useHintStyle()
  const detected = pads.find((candidate) => candidate.index === active)
  const { showPad, model } = hintGlyphs(detected, style)
  const pad = showPad ? detected : undefined
  const binding = JSON.parse(settings.bindingsJson) as number[]
  const key = (index: number, keyboard: string) => {
    const role = pad ? buttonRole(index) : null
    if (pad && role) return <PadKey model={model} button={role} />
    return (
      <span className="sh-key">{pad ? buttonHint(pad, index) : keyboard}</span>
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
