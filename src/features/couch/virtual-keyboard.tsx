import { useEffect, useRef, useState } from 'react'

import { eraseLast } from './navigation'
export function VirtualKeyboard({
  initial,
  onSubmit,
  onClose,
}: {
  initial: string
  onSubmit: (value: string) => void
  onClose: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [value, setValue] = useState(initial)
  useEffect(() => {
    const prior = document.activeElement as HTMLElement | null
    dialog.current?.showModal()
    dialog.current?.querySelector('button')?.focus()
    return () => {
      if (prior?.isConnected) prior.focus()
    }
  }, [])
  return (
    <dialog
      ref={dialog}
      className="couch-keyboard"
      aria-labelledby="couch-keyboard-title"
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
    >
      <h2 id="couch-keyboard-title">Search your library</h2>
      <input
        aria-label="Search text"
        value={value}
        maxLength={120}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            onSubmit(value)
          }
        }}
      />
      <div className="couch-keys">
        {'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'.split('').map((key) => (
          <button
            key={key}
            onClick={() => setValue((v) => (v + key).slice(0, 120))}
          >
            {key}
          </button>
        ))}
      </div>
      <div className="couch-actions">
        <button onClick={() => setValue((v) => (v + ' ').slice(0, 120))}>
          Space
        </button>
        <button onClick={() => setValue(eraseLast)}>Backspace</button>
        <button onClick={() => setValue('')}>Clear</button>
        <button onClick={() => onSubmit(value)}>Search</button>
        <button data-couch-back onClick={onClose}>
          Cancel
        </button>
      </div>
    </dialog>
  )
}
