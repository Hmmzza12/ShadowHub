import { useEffect, useState } from 'react'
import { useAppearance } from '@/features/appearance/appearance-context'
import { eraseLast } from '@/features/couch/navigation'
import './tv.css'

const GRID = [
  ...'abcdefghijklmnopqrstuvwxyz',
  '-',
  "'",
  '.',
  '&',
  ...'1234567890',
]
const QWERTY = ['qwertyuiop', 'asdfghjkl', 'zxcvbnm']
const DIGITS = ['1234567890', "-'.&!?", '']

/**
 * D3 on-screen keyboard (D44 per theme): Obsidian an A–Z grid, Aurora a QWERTY pill keyboard.
 * X deletes, Y types a space (the hint bar says so); Done or Enter submits.
 */
export function TvKeyboard({
  value,
  onChange,
  onDone,
  label = 'Search text',
}: {
  value: string
  onChange: (value: string) => void
  onDone: () => void
  label?: string
}) {
  const { appearance } = useAppearance()
  const pills = appearance.resolvedThemeId === 'aurora'
  const [digits, setDigits] = useState(false)
  const type = (key: string) => onChange((value + key).slice(0, 120))

  useEffect(() => {
    const onAction = (event: Event) => {
      const action = (event as CustomEvent).detail
      if (!document.activeElement?.closest('.tv-kb')) return
      if (action === 'options') {
        event.preventDefault()
        onChange(eraseLast(value))
      } else if (action === 'favorite') {
        event.preventDefault()
        type(' ')
      }
    }
    window.addEventListener('tv-action', onAction)
    return () => window.removeEventListener('tv-action', onAction)
  })

  const key = (char: string, first = false) => (
    <button
      key={char}
      type="button"
      className="tv-kb__key"
      data-focus-default={first || undefined}
      onClick={() => type(char)}
    >
      {char}
    </button>
  )
  return (
    <div className={pills ? 'tv-kb tv-kb--pills' : 'tv-kb tv-kb--grid'}>
      <div
        className="tv-kb__field"
        role="textbox"
        aria-label={label}
        aria-readonly="true"
      >
        {value}
        <span className="tv-kb__caret" aria-hidden="true" />
      </div>
      <div className="tv-kb__keys">
        {pills ? (
          <div className="tv-kb__rows">
            {(digits ? DIGITS : QWERTY).map((row, index) =>
              row ? (
                <div key={index} className="tv-kb__row">
                  {[...row].map((char, at) =>
                    key(char, index === 0 && at === 0),
                  )}
                  {index === 2 || (digits && index === 1) ? (
                    <button
                      type="button"
                      className="tv-kb__key tv-kb__key--wide"
                      aria-label="Delete"
                      onClick={() => onChange(eraseLast(value))}
                    >
                      ⌫
                    </button>
                  ) : null}
                </div>
              ) : null,
            )}
          </div>
        ) : (
          <div className="tv-kb__grid">
            {GRID.map((char, index) => key(char, index === 0))}
          </div>
        )}
        <div className="tv-kb__row tv-kb__row--actions">
          {pills ? (
            <button
              type="button"
              className="tv-kb__key tv-kb__key--wide"
              onClick={() => setDigits(!digits)}
            >
              {digits ? 'abc' : '123'}
            </button>
          ) : null}
          <button
            type="button"
            className="tv-kb__key tv-kb__key--space"
            onClick={() => type(' ')}
          >
            Space
          </button>
          {pills ? null : (
            <button
              type="button"
              className="tv-kb__key tv-kb__key--wide"
              onClick={() => onChange(eraseLast(value))}
            >
              ⌫ Delete
            </button>
          )}
          <button
            type="button"
            className="tv-kb__key tv-kb__key--wide"
            onClick={() => onChange('')}
          >
            Clear
          </button>
          <button
            type="button"
            className="tv-kb__key tv-kb__key--done"
            onClick={onDone}
          >
            Done
          </button>
        </div>
      </div>
    </div>
  )
}
