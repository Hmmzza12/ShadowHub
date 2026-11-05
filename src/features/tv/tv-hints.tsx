import type { ReactNode } from 'react'
import { useController } from '@/features/controller/controller-context'
import type { Action } from '@/features/controller/input'
import {
  buttonName,
  buttonRole,
  padFamily,
  type PadButton,
  type PadFamily,
} from '@/features/controller/pad-info'
import { buttonActions } from '@/features/controller/input'
import './tv.css'

/** Our own drawn face-button shapes for PlayStation pads (D27); no console logos. */
function Shape({ button }: { button: PadButton }) {
  const common = {
    width: 14,
    height: 14,
    viewBox: '0 0 16 16',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 2,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true,
  }
  if (button === 'south')
    return (
      <svg {...common}>
        <path d="M3.5 3.5l9 9M12.5 3.5l-9 9" />
      </svg>
    )
  if (button === 'east')
    return (
      <svg {...common}>
        <circle cx="8" cy="8" r="5" />
      </svg>
    )
  if (button === 'west')
    return (
      <svg {...common}>
        <rect x="3.5" y="3.5" width="9" height="9" />
      </svg>
    )
  return (
    <svg {...common}>
      <path d="M8 2.8L13.3 12.2H2.7Z" />
    </svg>
  )
}

const FACE: PadButton[] = ['south', 'east', 'west', 'north']

/** One button: a drawn shape (PlayStation face buttons) or its letters, with its name read out. */
export function PadKey({
  family,
  button,
}: {
  family: PadFamily
  button: PadButton
}) {
  const name = buttonName(family, button)
  const shape = family === 'playstation' && FACE.includes(button)
  return (
    <span className="tv-key" data-button={button}>
      {shape ? (
        <Shape button={button} />
      ) : (
        <span aria-hidden="true">{name}</span>
      )}
      <span className="sr-only">{name}</span>
    </span>
  )
}

/** Keyboard keys shown when no controller is in use. */
const KEYBOARD: Partial<Record<Action | 'move', string>> = {
  confirm: 'Enter',
  back: 'Esc',
  move: 'Arrows',
  menu: 'M',
}

export interface TvHint {
  /** A controller action from the bindings, or "move" for the D-pad / stick. */
  action: Action | 'move'
  label: string
  /** Shown on its own (for example "LB RB") instead of one bound button. */
  buttons?: PadButton[]
}

function KeysFor({
  hint,
  family,
  bindings,
}: {
  hint: TvHint
  family: PadFamily
  bindings: number[]
}): ReactNode {
  if (hint.buttons)
    return hint.buttons.map((button) => (
      <PadKey key={button} family={family} button={button} />
    ))
  if (hint.action === 'move')
    return (
      <span className="tv-key">
        <span aria-hidden="true">✛</span>
        <span className="sr-only">D-pad</span>
      </span>
    )
  const index = bindings[buttonActions.indexOf(hint.action as never)]
  const role = index === undefined ? null : buttonRole(index)
  if (!role)
    return (
      <span className="tv-key">
        <span aria-hidden="true">{index ?? '?'}</span>
        <span className="sr-only">Button {index}</span>
      </span>
    )
  return <PadKey family={family} button={role} />
}

/**
 * The hint bar every TV screen shows (D27): the detected pad's own buttons, or keyboard keys when
 * no controller is in use. Hints without a keyboard key are left out then.
 */
export function TvHints({ hints }: { hints: TvHint[] }) {
  const { pads, active, settings, available } = useController()
  const pad = pads.find((candidate) => candidate.index === active)
  const bindings = JSON.parse(settings.bindingsJson) as number[]
  const family = padFamily(pad)
  return (
    <div className="tv-hints" aria-label="Controls">
      {pad
        ? hints.map((hint) => (
            <span key={hint.label} className="tv-hint">
              <KeysFor hint={hint} family={family} bindings={bindings} />
              {hint.label}
            </span>
          ))
        : [
            available ? (
              <span key="press" className="tv-hint tv-hint--press">
                Press any button on your controller
              </span>
            ) : null,
            ...hints
              .filter((hint) => KEYBOARD[hint.action])
              .map((hint) => (
                <span key={hint.label} className="tv-hint">
                  <span className="tv-key tv-key--keyboard">
                    {KEYBOARD[hint.action]}
                  </span>
                  {hint.label}
                </span>
              )),
          ]}
    </div>
  )
}
