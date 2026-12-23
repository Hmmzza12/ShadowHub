import type { ReactNode } from 'react'
import type { Action } from '@/features/controller/input'
import { KEYBOARD, useActionKeys } from './action-keys'
import { PadKey } from './pad-key'
import './pad-key.css'

/**
 * The button for an action inside a sentence: drawn like the one on the connected controller (△ on PlayStation, Y on
 * Xbox), the key on a keyboard, or `without` when the keyboard has no key for it. Never write a button's name in a text.
 */
export function ActionKey({
  action,
  without = null,
}: {
  action: Action
  without?: ReactNode
}) {
  const { pad, model, roleOf, indexOf } = useActionKeys()
  if (!pad)
    return KEYBOARD[action] ? (
      <kbd className="sh-action-key sh-action-key--keyboard">
        {KEYBOARD[action]}
      </kbd>
    ) : (
      <>{without}</>
    )
  const role = roleOf(action)
  return (
    <span className="sh-action-key">
      {role ? (
        <PadKey model={model} button={role} />
      ) : (
        `button ${indexOf(action) ?? '?'}`
      )}
    </span>
  )
}

/** "Press LB or RB for another list." with the pad's own buttons; the keyboard has none, so it says where they are. */
export function OtherListHint() {
  const { pad } = useActionKeys()
  return pad ? (
    <>
      Press <ActionKey action="previous" /> or <ActionKey action="next" /> for
      another list.
    </>
  ) : (
    <>Pick another list above.</>
  )
}
