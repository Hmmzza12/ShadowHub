import { useSyncExternalStore } from 'react'
import { ACTIVITY_EVENT } from './input'

/**
 * Which device the person used last: the mouse, the keyboard or a controller. The page says so on `<html data-input>`,
 * and the stylesheet hides the mouse cursor while the keyboard or a controller is driving (it comes back with the
 * first movement of the mouse). The button hints follow the last of the keyboard and the controller.
 */
export type InputDevice = 'mouse' | 'keyboard' | 'pad'

let device: InputDevice = 'mouse'
/** The last of the keyboard and the controller; the hints show its keys. A pad is assumed until a key is pressed. */
let driver: 'keyboard' | 'pad' = 'pad'
const listeners = new Set<() => void>()

function record(next: InputDevice) {
  if (next !== device) {
    device = next
    document.documentElement.dataset.input = next
  }
  const nextDriver = next === 'mouse' ? driver : next
  if (nextDriver !== driver) {
    driver = nextDriver
    for (const listener of listeners) listener()
  }
}

/** Keys that are only held for another key (they say nothing about who is navigating). */
const HELD = new Set(['Shift', 'Control', 'Alt', 'Meta', 'CapsLock'])

/** Starts watching the devices; the returned function stops. Called once, at the app's root. */
export function startInputTracking() {
  let x = Number.NaN
  let y = Number.NaN
  const key = (event: KeyboardEvent) => {
    if (!HELD.has(event.key)) record('keyboard')
  }
  const pad = () => record('pad')
  // A mouse that has not moved does not count: a page that changes under a still pointer sends moves with the
  // same position, and those must not bring the cursor back.
  const move = (event: MouseEvent) => {
    if (event.screenX === x && event.screenY === y) return
    x = event.screenX
    y = event.screenY
    record('mouse')
  }
  const press = () => record('mouse')
  window.addEventListener('keydown', key, true)
  window.addEventListener(ACTIVITY_EVENT, pad)
  window.addEventListener('mousemove', move, true)
  window.addEventListener('pointerdown', press, true)
  window.addEventListener('wheel', press, true)
  return () => {
    window.removeEventListener('keydown', key, true)
    window.removeEventListener(ACTIVITY_EVENT, pad)
    window.removeEventListener('mousemove', move, true)
    window.removeEventListener('pointerdown', press, true)
    window.removeEventListener('wheel', press, true)
    delete document.documentElement.dataset.input
    device = 'mouse'
    driver = 'pad'
  }
}

/** The device whose buttons the hints show: the keyboard once its keys were used last, else the pad. */
export function useHintDriver(): 'keyboard' | 'pad' {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => driver,
    () => driver,
  )
}
