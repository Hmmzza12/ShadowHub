import type { CouchSettings } from '@/lib/couch-ipc'
import { actionsFor, InputGate, type Action, type Pad } from './input'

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
  constructor(
    private host: ControllerHost,
    private settings: CouchSettings,
    private emit: (action: Action) => void,
    private report: (pads: Pad[], active: number | null) => void,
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
    const active = pads.find((p) => p.index === this.selected) ?? pads[0]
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
    if (active)
      this.gate
        .sample(actionsFor(active, this.settings), now)
        .forEach((action) => this.emit(action))
    if (pads.length) this.frame = this.host.frame(this.poll)
    else this.timer = this.host.delay(() => this.poll(this.host.now()), 1000)
  }
}
