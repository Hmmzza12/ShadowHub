import { useEffect, useLayoutEffect, useRef } from 'react'
import { TvHints } from './tv-hints'
import { TvPreview, type Previewed } from './tv-preview'

/** The small live preview in the panel, with the button that opens it full screen. */
export function PreviewCard({ previewed }: { previewed: Previewed }) {
  return (
    <div className="tv-set__preview">
      <div className="tv-set__preview-tag">
        <span>LIVE PREVIEW</span>
        <span>Y · Full screen</span>
      </div>
      <TvPreview previewed={previewed} />
    </div>
  )
}

/** The preview over the whole screen (Y); B closes it. */
export function FullPreview({
  previewed,
  onClose,
}: {
  previewed: Previewed
  onClose: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const opener = useRef<Element | null>(null)
  useLayoutEffect(() => {
    const element = dialog.current
    if (!element) return
    opener.current = document.activeElement
    if (!element.open) element.show()
    element.querySelector<HTMLElement>('[data-focus-default]')?.focus()
    return () => {
      if (element.open) element.close()
      if (opener.current instanceof HTMLElement && opener.current.isConnected)
        opener.current.focus()
    }
  }, [])
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <dialog
      ref={dialog}
      className="tv-pvfull"
      aria-label="Preview of Home"
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
    >
      <TvPreview previewed={previewed} />
      <button
        type="button"
        className="tv-pvfull__hint"
        data-focus-default
        onClick={onClose}
      >
        B · Close the preview
      </button>
      <button type="button" hidden data-couch-back onClick={onClose}>
        Close
      </button>
      <div hidden>
        <TvHints hints={[{ action: 'back', label: 'Close' }]} />
      </div>
    </dialog>
  )
}
