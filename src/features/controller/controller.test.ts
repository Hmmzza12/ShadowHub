import { describe, expect, it, vi } from 'vitest'
import { defaultCouchSettings as settings } from '@/lib/couch-ipc'
import { actionsFor, buttonHint, InputGate, type Pad } from './input'
import { ControllerRuntime, type ControllerHost } from './runtime'
import { nearest } from './spatial'
import {
  eraseLast,
  gridLayout,
  gridNeighbor,
} from '@/features/couch/navigation'

function pad(
  buttons: number[] = [],
  axes = [0, 0],
  extra: Partial<Pad> = {},
): Pad {
  return {
    index: 0,
    id: 'Xbox standard',
    connected: true,
    mapping: 'standard',
    buttons: Array.from({ length: 18 }, (_, i) => ({
      pressed: buttons.includes(i),
      value: buttons.includes(i) ? 1 : 0,
    })),
    axes,
    ...extra,
  }
}
describe('controller normalization and release gating', () => {
  it('maps standard buttons and ignores drift', () => {
    expect([...actionsFor(pad([0, 5], [0.1, -0.2]), settings)]).toEqual([
      'confirm',
      'next',
    ])
    expect([...actionsFor(pad([], [0.9, 0.5]), settings)]).toEqual(['right'])
    expect([...actionsFor(pad([12]), settings)]).toEqual(['up'])
  })
  it('a flick of the right stick up or down is the A–Z jump, once per push, and drift is nothing (C3)', () => {
    expect([...actionsFor(pad([], [0, 0, 0, -0.9]), settings)]).toEqual([
      'jumpUp',
    ])
    expect([...actionsFor(pad([], [0, 0, 0, 0.9]), settings)]).toEqual([
      'jumpDown',
    ])
    expect(actionsFor(pad([], [0, 0, 0, 0.4]), settings).size).toBe(0)
    // It does not repeat while held: one push is one jump.
    const gate = new InputGate()
    expect(gate.sample(new Set(), 0)).toEqual([])
    const flick = new Set(['jumpDown' as const])
    expect(gate.sample(flick, 100)).toEqual(['jumpDown'])
    expect(gate.sample(flick, 700)).toEqual([])
    expect(gate.sample(flick, 2200)).toEqual([])
  })
  it('does not guess unmapped controllers; explicit opt-in enables configured buttons', () => {
    const device = pad([0], [0, 0], { mapping: '' })
    expect(actionsFor(device, settings).size).toBe(0)
    expect(
      actionsFor(device, { ...settings, allowUnmapped: true }).has('confirm'),
    ).toBe(true)
    expect(
      actionsFor(pad([0], [0, 0], { connected: false }), settings).size,
    ).toBe(0)
  })
  it('requires neutral after activation and never repeats confirm/back', () => {
    const gate = new InputGate()
    expect(gate.sample(new Set(['confirm']), 0)).toEqual([])
    gate.sample(new Set(), 1)
    expect(gate.sample(new Set(['confirm']), 10)).toEqual(['confirm'])
    expect(gate.sample(new Set(['confirm']), 5000)).toEqual([])
    gate.reset()
    expect(gate.sample(new Set(['confirm']), 6000)).toEqual([])
  })
  it('debounces rapid confirm edges even when the button is released', () => {
    const gate = new InputGate()
    gate.sample(new Set(), 0)
    expect(gate.sample(new Set(['confirm']), 10)).toEqual(['confirm'])
    gate.sample(new Set(), 20)
    expect(gate.sample(new Set(['confirm']), 30)).toEqual([])
    gate.sample(new Set(), 200)
    expect(gate.sample(new Set(['confirm']), 210)).toEqual(['confirm'])
  })
  it('repeats directions with bounded acceleration but prioritizes back over confirm', () => {
    const gate = new InputGate()
    gate.sample(new Set(), 0)
    expect(gate.sample(new Set(['down']), 10)).toEqual(['down'])
    expect(gate.sample(new Set(['down']), 300)).toEqual([])
    expect(gate.sample(new Set(['down']), 370)).toEqual(['down'])
    expect(gate.sample(new Set(['down']), 2000)).toEqual(['down'])
    expect(gate.sample(new Set(['down']), 2075)).toEqual(['down'])
    expect(gate.sample(new Set(['confirm', 'back']), 2100)).toEqual(['back'])
  })
  it('respects rebindings and hints without using device ID to infer input mapping', () => {
    expect(
      actionsFor(pad([1]), {
        ...settings,
        bindingsJson: '[1,0,2,3,4,5,6,7,9,8]',
      }).has('confirm'),
    ).toBe(true)
    expect(buttonHint({ id: 'DualSense', mapping: 'standard' }, 0)).toBe(
      'Cross',
    )
    expect(buttonHint({ id: 'Xbox', mapping: 'standard' }, 0)).toBe('A')
    expect(buttonHint({ id: 'DualSense', mapping: '' }, 0)).toBe('Button 0')
  })
})

describe('poll lifecycle', () => {
  function fixture() {
    let devices: (Pad | null)[] = []
    let callback: ((now: number) => void) | undefined
    const host: ControllerHost = {
      read: () => devices,
      frame: vi.fn((fn) => {
        callback = fn
        return 1
      }),
      cancelFrame: vi.fn(),
      delay: vi.fn(() => 2),
      cancelDelay: vi.fn(),
      now: () => 0,
    }
    const emit = vi.fn()
    const report = vi.fn()
    const activity = vi.fn()
    const runtime = new ControllerRuntime(
      host,
      settings,
      emit,
      report,
      activity,
    )
    return {
      host,
      runtime,
      emit,
      report,
      activity,
      devices: (next: (Pad | null)[]) => {
        devices = next
      },
      tick: (now: number) => callback?.(now),
    }
  }
  it('uses slow discovery with no device and cancels every scheduled task on stop', () => {
    const f = fixture()
    f.runtime.start()
    f.runtime.start()
    expect(f.host.frame).not.toHaveBeenCalled()
    expect(f.host.delay).toHaveBeenCalledTimes(1)
    expect(f.host.delay).toHaveBeenCalledWith(expect.any(Function), 1000)
    f.runtime.stop()
    expect(f.host.cancelDelay).toHaveBeenCalledWith(2)
  })
  it('disconnect/reconnect and resume cannot re-emit held confirm', () => {
    const f = fixture()
    f.devices([pad()])
    f.runtime.start()
    f.devices([pad([0])])
    f.tick(10)
    expect(f.emit).toHaveBeenCalledTimes(1)
    f.runtime.stop()
    f.runtime.start()
    f.tick(20)
    expect(f.emit).toHaveBeenCalledTimes(1)
    f.devices([])
    f.tick(30)
    expect(f.report).toHaveBeenLastCalledWith([], null)
    f.devices([pad([0])])
    f.runtime.wake()
    f.tick(50)
    expect(f.emit).toHaveBeenCalledTimes(1)
    f.runtime.stop()
    expect(f.host.cancelFrame).toHaveBeenCalled()
  })
  it('only uses the selected device and safely falls back when it disappears', () => {
    const f = fixture()
    f.devices([pad(), pad([0], [0, 0], { index: 1 })])
    f.runtime.start()
    f.tick(10)
    expect(f.emit).not.toHaveBeenCalled()
    f.runtime.select(1)
    f.tick(20)
    expect(f.emit).not.toHaveBeenCalled()
    f.devices([pad([], [0, 0], { index: 1 })])
    f.tick(30)
    f.devices([pad([0], [0, 0], { index: 1 })])
    f.tick(40)
    expect(f.emit).toHaveBeenCalledWith('confirm')
    f.devices([pad([0])])
    f.tick(50)
    expect(f.emit).toHaveBeenCalledTimes(1)
    f.runtime.stop()
  })
})
describe('one pad seen twice', () => {
  function fixture() {
    let devices: (Pad | null)[] = []
    let callback: ((now: number) => void) | undefined
    const host: ControllerHost = {
      read: () => devices,
      frame: vi.fn((fn) => {
        callback = fn
        return 1
      }),
      cancelFrame: vi.fn(),
      delay: vi.fn(() => 2),
      cancelDelay: vi.fn(),
      now: () => 0,
    }
    const emit = vi.fn()
    const activity = vi.fn()
    const runtime = new ControllerRuntime(
      host,
      settings,
      emit,
      vi.fn(),
      activity,
    )
    return {
      runtime,
      emit,
      activity,
      at: (now: number, next: (Pad | null)[]) => {
        devices = next
        callback?.(now)
      },
      start: (next: (Pad | null)[]) => {
        devices = next
        runtime.start()
      },
    }
  }
  const real = (buttons: number[] = []) =>
    pad(buttons, [0, 0], {
      index: 0,
      id: 'DualSense Wireless Controller (STANDARD GAMEPAD Vendor: 054c)',
    })
  const mirror = (buttons: number[] = []) =>
    pad(buttons, [0, 0], {
      index: 1,
      id: 'Xbox 360 Controller (XInput STANDARD GAMEPAD)',
    })

  it('acts once when a real pad and its virtual copy press together', () => {
    const f = fixture()
    f.start([real(), mirror()])
    f.at(16, [real([1]), mirror([1])])
    f.at(32, [real(), mirror()])
    expect(f.emit.mock.calls).toEqual([['back']])
  })
  it('ignores a copy that lags a frame behind', () => {
    const f = fixture()
    f.start([real(), mirror()])
    f.at(16, [real([1]), mirror()])
    f.at(32, [real(), mirror([1])])
    f.at(48, [real(), mirror()])
    expect(f.emit.mock.calls).toEqual([['back']])
  })
  it('follows the pad in use when the first one listed stays idle (a hidden or dead copy)', () => {
    const f = fixture()
    f.start([mirror(), { ...real(), index: 2 }])
    // The first press only moves to the pad in use; it is not acted on.
    f.at(16, [mirror(), { ...real([9]), index: 2 }])
    expect(f.emit).not.toHaveBeenCalled()
    f.at(700, [mirror(), { ...real(), index: 2 }])
    f.at(716, [mirror(), { ...real([9]), index: 2 }])
    expect(f.emit.mock.calls).toEqual([['menu']])
  })
  it('reports use once per press, including the press that reveals a pad', () => {
    const f = fixture()
    f.start([])
    // Chromium reveals a pad on its first press; gamepadconnected wakes the runtime.
    f.start([real([3])])
    f.runtime.wake()
    f.at(32, [real([3])])
    expect(f.activity).toHaveBeenCalledTimes(1)
    expect(f.emit).not.toHaveBeenCalled()
    f.at(48, [real()])
    f.at(64, [real([0])])
    expect(f.activity).toHaveBeenCalledTimes(2)
  })
})
describe('geometry and search text', () => {
  it('chooses aligned geometry rather than DOM order', () => {
    expect(
      nearest(
        { left: 0, top: 0, width: 50, height: 50 },
        [
          {
            value: 'diagonal',
            rect: { left: 55, top: 100, width: 50, height: 50 },
          },
          {
            value: 'aligned',
            rect: { left: 150, top: 0, width: 50, height: 50 },
          },
        ],
        'right',
      ),
    ).toBe('aligned')
  })
  it('navigates unmounted rows using measured columns without horizontal wrapping', () => {
    expect(gridLayout(1000).columns).toBe(4)
    expect(gridNeighbor(97, 5000, 1000, 'down')).toBe(101)
    expect(gridNeighbor(3, 5000, 1000, 'right')).toBeUndefined()
    expect(gridNeighbor(0, 5000, 1000, 'up')).toBeUndefined()
    expect(gridNeighbor(0, 5000, 480, 'down')).toBe(2)
    expect(gridNeighbor(7, 9, 1000, 'down')).toBe(8)
  })
  it('deletes complete Unicode graphemes', () => {
    expect(eraseLast('Game👨‍👩‍👧')).toBe('Game')
    expect(eraseLast('Cafe\u0301')).toBe('Caf')
    expect(eraseLast('')).toBe('')
  })
})
