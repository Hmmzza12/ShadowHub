import { useController } from '@/features/controller/controller-context'
import { hintGlyphs, useHintStyle } from '@/features/controller/hint-style'
import {
  buttonActions,
  type Action,
  type Pad,
} from '@/features/controller/input'
import {
  buttonRole,
  type PadButton,
  type PadModel,
} from '@/features/controller/pad-info'

/** Keyboard keys of the actions that have one. */
export const KEYBOARD: Partial<Record<Action | 'move', string>> = {
  confirm: 'Enter',
  back: 'Esc',
  move: 'Arrows',
  menu: 'M',
  favorite: 'F',
  search: '/',
}

/** What the pad in use, or the keyboard, has for an action: its own button also when it was given another one. */
export function useActionKeys(): {
  pad: Pad | undefined
  model: PadModel
  roleOf: (action: Action) => PadButton | null
  indexOf: (action: Action) => number | undefined
} {
  const { pads, active, settings } = useController()
  const style = useHintStyle()
  const detected = pads.find((candidate) => candidate.index === active)
  const { showPad, model } = hintGlyphs(detected, style)
  const bindings = JSON.parse(settings.bindingsJson) as number[]
  const indexOf = (action: Action) =>
    bindings[buttonActions.indexOf(action as never)]
  return {
    pad: showPad ? detected : undefined,
    model,
    indexOf,
    roleOf: (action) => buttonRole(indexOf(action) ?? -1),
  }
}
