import { useSyncExternalStore } from 'react'
import type { HintStyle } from '@/lib/ui-ipc'
import type { Pad } from './input'
import { useHintDriver } from './last-input'
import { padFamily, padModel, type PadModel } from './pad-info'

/**
 * Settings › Button hints (D27): "auto" follows the pad used last; the others always show Xbox
 * letters, PlayStation shapes or keyboard keys. Kept here so any component can read it.
 */
let style: HintStyle = 'auto'
const listeners = new Set<() => void>()

export function setHintStyle(next: HintStyle) {
  if (next === style) return
  style = next
  for (const listener of listeners) listener()
}

export function useHintStyle(): HintStyle {
  const chosen = useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => style,
    () => style,
  )
  const driver = useHintDriver()
  // "Auto" follows the device used last: once the keyboard was, the hints show its keys.
  return chosen === 'auto' && driver === 'keyboard' ? 'keyboard' : chosen
}

/** Whether pad buttons are shown, and in which glyph set. */
export function hintGlyphs(
  pad: Pick<Pad, 'id' | 'mapping'> | undefined,
  chosen: HintStyle,
): { showPad: boolean; model: PadModel } {
  if (chosen === 'keyboard') return { showPad: false, model: padModel(pad) }
  if (chosen === 'xbox') return { showPad: !!pad, model: 'xbox' }
  if (chosen === 'playstation')
    return {
      showPad: !!pad,
      model:
        pad && padFamily(pad) === 'playstation' ? padModel(pad) : 'dualsense',
    }
  return { showPad: !!pad, model: padModel(pad) }
}
