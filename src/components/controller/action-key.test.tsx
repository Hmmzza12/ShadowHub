import { render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { ControllerContext } from '@/features/controller/controller-context'
import { setHintStyle } from '@/features/controller/hint-style'
import type { Action, Pad } from '@/features/controller/input'
import { defaultCouchSettings } from '@/lib/couch-ipc'
import { ActionKey, OtherListHint } from './action-key'

const SONY = 'DualSense Wireless Controller (Vendor: 054c Product: 0ce6)'
const XBOX = 'Xbox 360 Controller (XInput STANDARD GAMEPAD)'

function shown(
  id: string | null,
  node: React.ReactNode,
  bindingsJson = defaultCouchSettings.bindingsJson,
) {
  const pad: Pad | null = id
    ? {
        index: 0,
        id,
        mapping: 'standard',
        connected: true,
        buttons: [],
        axes: [],
      }
    : null
  const view = render(
    <ControllerContext.Provider
      value={{
        settings: { ...defaultCouchSettings, bindingsJson },
        pads: pad ? [pad] : [],
        active: pad ? 0 : null,
        select: () => {},
        save: async () => {},
        available: true,
      }}
    >
      {node}
    </ControllerContext.Provider>,
  )
  const text = view.container.textContent
  view.unmount()
  return text
}
const key = (action: Action) => (
  <p>
    Press <ActionKey action={action} /> on a game
  </p>
)

afterEach(() => setHintStyle('auto'))

describe('a button named in a sentence', () => {
  it('is the one of the connected controller, or the key of the keyboard', () => {
    expect(shown(SONY, key('favorite'))).toBe('Press Triangle on a game')
    expect(shown(XBOX, key('favorite'))).toBe('Press Y on a game')
    expect(shown(null, key('favorite'))).toBe('Press F on a game')
    expect(shown(SONY, key('menu'))).toBe('Press Options on a game')
    expect(shown(null, key('back'))).toBe('Press Esc on a game')
  })

  it('follows a button that was given to another action', () => {
    const bindings = JSON.parse(defaultCouchSettings.bindingsJson) as number[]
    // Favorite on X, details on Y.
    ;[bindings[2], bindings[3]] = [bindings[3]!, bindings[2]!]
    expect(shown(XBOX, key('favorite'), JSON.stringify(bindings))).toBe(
      'Press X on a game',
    )
  })

  it('follows Settings › Button hints', () => {
    setHintStyle('playstation')
    expect(shown(XBOX, key('favorite'))).toBe('Press Triangle on a game')
    setHintStyle('keyboard')
    expect(shown(XBOX, key('favorite'))).toBe('Press F on a game')
  })

  it('never names a bumper to a person at the keyboard', () => {
    expect(shown(SONY, <OtherListHint />)).toBe(
      'Press L1 or R1 for another list.',
    )
    expect(shown(XBOX, <OtherListHint />)).toBe(
      'Press LB or RB for another list.',
    )
    expect(shown(null, <OtherListHint />)).toBe('Pick another list above.')
  })
})
