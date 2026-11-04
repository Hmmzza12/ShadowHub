import type { CouchSettings } from '@/lib/couch-ipc'
import { actionsFor, InputGate, type Action, type Pad } from './input'

/** Any button or stick past half travel: someone is using this pad. */
function inUse(pad: Pad) {
  return (
    pad.buttons.some((button) => button.pressed || button.value > 0.6) ||
    pad.axes.some((axis) => Math.abs(axis) > 0.6)
  )
}

/**
 * A pad may appear twice (a DualSense plus a DS4Windows or Steam Input virtual Xbox pad), and the
 * copy can lag a frame behind. The runtime follows one pad: it moves to another pad only while
 * the followed one is idle, never within this long of a switch or an action, and the press that
 * moves it is not acted on (the new pad must be released first).
 */
const SWITCH_QUIET_MS = 600

export interface ControllerHost {
  read: () => readonly (Pad | null)[]
  frame: (callback: (now: number) => void) => number
  cancelFrame: (id: number) => void
  delay: (callback: () => void, ms: number) => number
  cancelDelay: (id: number) => void
  now: () => number
}
export class ControllerRuntime {
  private frame: number | null = null
  private timer: number | null = null
  private running = false
  private gate = new InputGate()
  private identity = ''
  private deviceList = ''
  private selected: number | null = null
  private lastChange = -Infinity
  private busy = false
  constructor(
    private host: ControllerHost,
    private settings: CouchSettings,
    private emit: (action: Action) => void,
    private report: (pads: Pad[], active: number | null) => void,
    /** Called when the followed pad goes from idle to in use, even for a press not acted on. */
    private activity: () => void = () => {},
  ) {}
  configure(settings: CouchSettings) {
    this.settings = settings
    this.gate.reset()
  }
  select(index: number) {
    this.selected = index
    this.identity = ''
    this.gate.reset()
    this.wake()
  }
  start() {
    if (this.running) return
    this.running = true
    this.gate.reset()
    this.poll(this.host.now())
  }
  stop() {
    this.running = false
    if (this.frame !== null) this.host.cancelFrame(this.frame)
    if (this.timer !== null) this.host.cancelDelay(this.timer)
    this.frame = this.timer = null
    this.gate.reset()
  }
  wake() {
    if (this.running) {
      this.stop()
      this.start()
    }
  }
  private poll = (now: number) => {
    this.frame = this.timer = null
    if (!this.running) return
    let pads: Pad[] = []
    try {
      pads = this.host.read().filter((p): p is Pad => !!p?.connected)
    } catch {
      /* API unavailable; keyboard stays usable. */
    }
    const usable = (p: Pad) =>
      p.mapping === 'standard' || this.settings.allowUnmapped
    let active = pads.find((p) => p.index === this.selected) ?? pads[0]
    if (active && !inUse(active) && now - this.lastChange >= SWITCH_QUIET_MS) {
      const other = pads.find((p) => p !== active && usable(p) && inUse(p))
      if (other) {
        active = other
        this.lastChange = now
      }
    }
    this.selected = active?.index ?? null
    const identity = active
      ? `${active.index}:${active.id}:${active.mapping}`
      : ''
    if (identity !== this.identity) {
      this.identity = identity
      this.gate.reset()
    }
    const list = JSON.stringify([
      pads.map((p) => [p.index, p.id, p.mapping]),
      this.selected,
    ])
    if (list !== this.deviceList) {
      this.deviceList = list
      this.report(pads, this.selected)
    }
    const busy = !!active && inUse(active)
    if (busy && !this.busy) this.activity()
    this.busy = busy
    if (active) {
      const actions = this.gate.sample(actionsFor(active, this.settings), now)
      if (actions.length) this.lastChange = now
      actions.forEach((action) => this.emit(action))
    }
    if (pads.length) this.frame = this.host.frame(this.poll)
    else this.timer = this.host.delay(() => this.poll(this.host.now()), 1000)
  }
}
