import { useContext, useEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { playSound } from '@/features/sound/engine'
import { popHints } from '@/features/motion/pack-2'
import { toasts } from '@/features/feedback/toast-queue'
import { useController } from '@/features/controller/controller-context'
import type { Action } from '@/features/controller/input'
import { KEYBOARD } from '@/components/controller/action-keys'
import { PadKey } from '@/components/controller/pad-key'
import {
  buttonRole,
  padName,
  type PadButton,
  type PadModel,
} from '@/features/controller/pad-info'
import { hintGlyphs, useHintStyle } from '@/features/controller/hint-style'
import { buttonActions } from '@/features/controller/input'
import { useUiPreferencesQuery } from '@/features/settings/ui-preferences'
import { HintSlotContext } from './tv-hint-slot'
import './tv.css'

export interface TvHint {
  /** A controller action from the bindings, or "move" for the D-pad / stick. */
  action: Action | 'move'
  label: string
  /** Shown on its own (for example "LB RB") instead of one bound button. */
  buttons?: (PadButton | 'rightStick')[]
}

/** The bumpers and triggers go by what they do: when that was given another button, that one is shown. */
const DOES: Partial<Record<PadButton | 'rightStick', Action>> = {
  leftBumper: 'previous',
  rightBumper: 'next',
  leftTrigger: 'pageUp',
  rightTrigger: 'pageDown',
}
function bound(button: PadButton | 'rightStick', bindings: number[]) {
  const action = DOES[button]
  if (!action) return button
  return (
    buttonRole(bindings[buttonActions.indexOf(action as never)] ?? -1) ?? button
  )
}

function KeysFor({
  hint,
  model,
  bindings,
}: {
  hint: TvHint
  model: PadModel
  bindings: number[]
}): ReactNode {
  if (hint.buttons)
    return hint.buttons.map((button) => (
      <PadKey key={button} model={model} button={bound(button, bindings)} />
    ))
  if (hint.action === 'move') return <PadKey model={model} button="dpad" />
  const index = bindings[buttonActions.indexOf(hint.action as never)]
  const role = index === undefined ? null : buttonRole(index)
  if (!role)
    return (
      <span className="tv-key">
        <span aria-hidden="true">{index ?? '?'}</span>
        <span className="sr-only">Button {index}</span>
      </span>
    )
  return <PadKey model={model} button={role} />
}

/**
 * The hint bar every TV screen shows (D27): the detected pad's own buttons, or keyboard keys when
 * no controller is in use. Hints without a keyboard key are left out then.
 */
export function TvHints({ hints: given }: { hints: TvHint[] }) {
  const slot = useContext(HintSlotContext)
  const { pads, active, settings, available } = useController()
  // "Open details first" off: A plays and X opens details, so their hints swap too.
  const detailsFirst = useUiPreferencesQuery().data?.openDetailsFirst ?? true
  const hints = detailsFirst ? given : swapPlayAndDetails(given)
  const style = useHintStyle()
  const detected = pads.find((candidate) => candidate.index === active)
  // Settings › Button hints: the detected pad, one glyph set always, or keyboard keys.
  const { showPad, model } = hintGlyphs(detected, style)
  const pad = showPad ? detected : undefined
  const bindings = JSON.parse(settings.bindingsJson) as number[]
  // D66 (21): when the pad's own buttons replace the keyboard keys, the hints pop in one by one.
  const bar = useRef<HTMLDivElement>(null)
  const wasPad = useRef(!!pad)
  useEffect(() => {
    if (pad && !wasPad.current && bar.current) {
      playSound('connected')
      // Shadow Mode tells it as a toast too (design 10); the sound is the one above.
      toasts.done({
        kind: 'controller',
        title: 'Controller connected',
        detail: padName(pad) ?? undefined,
      })
    }
    if (pad && !wasPad.current && bar.current)
      popHints(bar.current.querySelectorAll<HTMLElement>('.tv-hint'))
    wasPad.current = !!pad
  }, [pad])
  const content = (
    <div className="tv-hints" aria-label="Controls" ref={bar}>
      {pad
        ? hints.map((hint) => (
            <span key={hint.label} className="tv-hint">
              <KeysFor hint={hint} model={model} bindings={bindings} />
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
  return slot ? createPortal(content, slot) : content
}

/** Swaps the actions of the "Details" (A) and "Play" (X) hints when both are shown. */
function swapPlayAndDetails(hints: TvHint[]): TvHint[] {
  const details = hints.find(
    (hint) => hint.action === 'confirm' && hint.label === 'Details',
  )
  const play = hints.find(
    (hint) => hint.action === 'options' && hint.label === 'Play',
  )
  if (!details || !play) return hints
  return hints.map((hint) =>
    hint === details
      ? { ...hint, action: 'options' }
      : hint === play
        ? { ...hint, action: 'confirm' }
        : hint,
  )
}
