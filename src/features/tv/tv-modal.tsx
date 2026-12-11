import { useEffect, useLayoutEffect, useRef } from 'react'
import { KeyHints } from '@/components/feedback/modal-dialog'
import { playSound } from '@/features/sound/engine'
import { finish, queueIndex, useModal, type Entry } from './tv-modal-store'
import './tv-modal.css'

/** Draws the modal that is open (one at a time; the next waits). Lives inside the 1280 x 720 canvas. */
export function TvModalHost() {
  const entry = useModal()
  return entry ? (
    <Modal key={queueIndex(entry) + entry.spec.title} entry={entry} />
  ) : null
}

function Modal({ entry }: { entry: Entry }) {
  const { spec } = entry
  const dialog = useRef<HTMLDialogElement>(null)
  const opener = useRef<Element | null>(null)
  const list = Boolean(spec.options)
  useLayoutEffect(() => {
    const element = dialog.current
    if (!element) return
    opener.current = document.activeElement
    // Not showModal(): that would sit in the browser's top layer, outside the scaled canvas.
    if (!element.open) element.show()
    const start = list
      ? element.querySelector<HTMLElement>(
          `[data-option="${CSS.escape(spec.selected ?? spec.options![0]!.id)}"]`,
        )
      : (element.querySelector<HTMLElement>('[data-safe="true"]') ??
        element.querySelector<HTMLElement>('[data-tone="plain"]') ??
        element.querySelector<HTMLElement>('button[data-id]'))
    start?.focus({ preventScroll: true })
    playSound('quickOpen')
    return () => {
      if (opener.current instanceof HTMLElement && opener.current.isConnected)
        opener.current.focus({ preventScroll: true })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once, when it opens
  }, [])
  // The D-pad: ←→ across the buttons, ↑↓ down a list; the ends give the soft thud. Nothing else moves focus.
  useEffect(() => {
    const element = dialog.current
    if (!element) return
    const move = (event: Event) => {
      const direction = (event as CustomEvent<string>).detail
      event.preventDefault()
      const items = [
        ...element.querySelectorAll<HTMLElement>(
          list ? '[data-option]' : 'button[data-id]',
        ),
      ]
      const forward = list ? 'down' : 'right'
      const backward = list ? 'up' : 'left'
      if (direction !== forward && direction !== backward) return
      const at = items.indexOf(document.activeElement as HTMLElement)
      const next = at + (direction === forward ? 1 : -1)
      if (next < 0 || next >= items.length) {
        playSound('edge')
        return
      }
      items[next]!.focus({ preventScroll: true })
    }
    element.addEventListener('tv-direction', move)
    return () => element.removeEventListener('tv-direction', move)
  }, [list])
  const cancel = () => finish(entry, null)
  return (
    <div className="tv-modal-layer">
      <dialog
        ref={dialog}
        className="tv-modal"
        data-tv-modal
        aria-modal="true"
        aria-labelledby="tv-modal-title"
        onCancel={(event) => {
          event.preventDefault()
          cancel()
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape' || event.key === 'Backspace') {
            event.preventDefault()
            event.stopPropagation()
            cancel()
          }
        }}
      >
        {spec.icon ? (
          <div
            className="tv-modal__icon"
            data-tone={spec.icon.tone}
            aria-hidden="true"
          >
            {spec.icon.glyph}
          </div>
        ) : null}
        <h2 id="tv-modal-title">{spec.title}</h2>
        {spec.body ? <p>{spec.body}</p> : null}
        {spec.options ? (
          <div
            className="tv-modal__opts"
            role="listbox"
            aria-label={spec.title}
          >
            {spec.options.map((option) => (
              <button
                key={option.id}
                type="button"
                role="option"
                className="tv-modal__opt"
                data-option={option.id}
                aria-selected={option.id === spec.selected}
                onClick={() => finish(entry, option.id)}
              >
                <span className="tv-modal__radio" aria-hidden="true" />
                <span>
                  {option.label}
                  {option.hint ? <small>{option.hint}</small> : null}
                </span>
              </button>
            ))}
          </div>
        ) : (
          <div className="tv-modal__btns">
            {(spec.buttons ?? []).map((button, index) => (
              <button
                key={button.id}
                type="button"
                className="tv-modal__btn"
                data-id={button.id}
                data-tone={button.tone ?? 'plain'}
                data-safe={button.safe || undefined}
                onClick={() => finish(entry, button.id)}
              >
                {index === 0 ? (
                  <span className="tv-modal__glyph" aria-hidden="true">
                    B
                  </span>
                ) : null}
                {button.label}
              </button>
            ))}
          </div>
        )}
        <div className="tv-modal__hints">
          <span>{list ? '↑↓ Move' : '←→ Move'}</span>
          <KeyHints />
        </div>
        <button type="button" hidden data-couch-back onClick={cancel}>
          Cancel
        </button>
      </dialog>
    </div>
  )
}
