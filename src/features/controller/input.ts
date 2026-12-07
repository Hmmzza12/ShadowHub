import type { CouchSettings } from '@/lib/couch-ipc'

export const buttonActions = [
  'confirm',
  'back',
  'options',
  'favorite',
  'previous',
  'next',
  'pageUp',
  'pageDown',
  'menu',
  'search',
] as const
export type Direction = 'up' | 'down' | 'left' | 'right'
/** A flick of the right stick up or down (the Library's A–Z jump). It has no button of its own. */
export type Flick = 'jumpUp' | 'jumpDown'
export type Action = (typeof buttonActions)[number] | Direction | Flick
export interface Pad {
  index: number
  id: string
  mapping: string
  connected: boolean
  buttons: readonly { pressed: boolean; value: number }[]
  axes: readonly number[]
}
export function actionsFor(pad: Pad, settings: CouchSettings): Set<Action> {
  const actions = new Set<Action>()
  if (!pad.connected || (pad.mapping !== 'standard' && !settings.allowUnmapped))
    return actions
  const pressed = (i: number) =>
    !!pad.buttons[i]?.pressed || (pad.buttons[i]?.value ?? 0) > 0.6
  const bindings = JSON.parse(settings.bindingsJson) as number[]
  buttonActions.forEach((action, i) => {
    if (pressed(bindings[i]!)) actions.add(action)
  })
  const x = pad.axes[0] ?? 0
  const y = pad.axes[1] ?? 0
  // Dominant axis suppresses noisy diagonal oscillation; D-pad remains authoritative.
  if (pressed(12)) actions.add('up')
  else if (pressed(13)) actions.add('down')
  else if (Math.abs(y) >= Math.abs(x) && Math.abs(y) > settings.deadzone)
    actions.add(y < 0 ? 'up' : 'down')
  if (pressed(14)) actions.add('left')
  else if (pressed(15)) actions.add('right')
  else if (Math.abs(x) > Math.abs(y) && Math.abs(x) > settings.deadzone)
    actions.add(x < 0 ? 'left' : 'right')
  // The right stick: a flick up or down, once per push (it repeats only after it returns to rest).
  const flick = pad.axes[3] ?? 0
  if (flick <= -0.6) actions.add('jumpUp')
  else if (flick >= 0.6) actions.add('jumpDown')
  return actions
}
export function isDirection(action: Action): action is Direction {
  return ['up', 'down', 'left', 'right'].includes(action)
}
// Stateful only for one active device. Reconnection/focus changes require a neutral sample.
export class InputGate {
  private ready = false
  private held = new Map<Action, { start: number; next: number }>()
  private lastPress = new Map<Action, number>()
  reset() {
    this.ready = false
    this.held.clear()
    this.lastPress.clear()
  }
  sample(actions: Set<Action>, now: number): Action[] {
    if (!this.ready) {
      if (actions.size === 0) this.ready = true
      return []
    }
    const emitted: Action[] = []
    for (const action of this.held.keys())
      if (!actions.has(action)) this.held.delete(action)
    for (const action of actions) {
      const held = this.held.get(action)
      if (!held) {
        this.held.set(action, { start: now, next: now + 360 })
        if (
          isDirection(action) ||
          now - (this.lastPress.get(action) ?? -Infinity) >= 180
        ) {
          emitted.push(action)
          this.lastPress.set(action, now)
        }
      } else if (isDirection(action) && now >= held.next) {
        held.next = now + (now - held.start > 1500 ? 75 : 140)
        emitted.push(action)
      }
    }
    // A conflicting Back/Confirm or Menu/Confirm must never activate a destructive action.
    return emitted.includes('back') || emitted.includes('menu')
      ? emitted.filter((a) => a !== 'confirm')
      : emitted
  }
}
export function buttonHint(
  pad: Pick<Pad, 'id' | 'mapping'> | undefined,
  index: number,
) {
  if (!pad || pad.mapping !== 'standard') return `Button ${index}`
  const sony = /sony|dualshock|dualsense|054c/i.test(pad.id)
  if (!sony && !/xbox|xinput|045e/i.test(pad.id)) return `Button ${index}`
  const names = sony
    ? [
        'Cross',
        'Circle',
        'Square',
        'Triangle',
        'L1',
        'R1',
        'L2',
        'R2',
        'Share',
        'Options',
      ]
    : ['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'View', 'Menu']
  return names[index] ?? `Button ${index}`
}

/** A pad went from idle to in use (any button), even when the press is not acted on. */
export const ACTIVITY_EVENT = 'shadow-controller-activity'
export function emitActivity() {
  window.dispatchEvent(new Event(ACTIVITY_EVENT))
}

export const ACTION_EVENT = 'shadow-controller-action'
export function emitAction(action: Action) {
  window.dispatchEvent(
    new CustomEvent<Action>(ACTION_EVENT, { detail: action }),
  )
}
