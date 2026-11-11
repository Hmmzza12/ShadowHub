import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ControllerContext } from '@/features/controller/controller-context'
import { hintGlyphs, setHintStyle } from '@/features/controller/hint-style'
import type { Pad } from '@/features/controller/input'
import { defaultCouchSettings, type CouchSettings } from '@/lib/couch-ipc'
import { defaultUiPreferences, uiIpc } from '@/lib/ui-ipc'
import { ControllersPage } from './controllers-page'

const dualsense: Pad = {
  index: 0,
  id: 'DualSense Wireless Controller (Vendor: 054c Product: 0ce6)',
  mapping: 'standard',
} as Pad

function renderPage(pad: Pad | null) {
  vi.spyOn(uiIpc, 'get').mockResolvedValue(defaultUiPreferences)
  const saveUi = vi.spyOn(uiIpc, 'save').mockImplementation(async (n) => n)
  const save = vi.fn<(settings: CouchSettings) => Promise<void>>(async () => {})
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={new QueryClient()}>
      <ControllerContext.Provider
        value={{
          settings: defaultCouchSettings,
          pads: pad ? [pad] : [],
          active: pad ? pad.index : null,
          select: () => {},
          save,
          available: true,
        }}
      >
        {children}
      </ControllerContext.Provider>
    </QueryClientProvider>
  )
  render(<ControllersPage />, { wrapper })
  return { save, saveUi }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  setHintStyle('auto')
})

describe('Controllers (Batch E5)', () => {
  it('names the detected pad and lights the buttons held down, in its own symbols', async () => {
    const buttons = Array.from({ length: 17 }, () => ({
      pressed: false,
      touched: false,
      value: 0,
    }))
    buttons[0]!.pressed = true
    vi.stubGlobal('navigator', {
      ...navigator,
      getGamepads: () => [{ ...dualsense, buttons }],
    })
    renderPage(dualsense)
    expect(screen.getByText('DualSense Wireless Controller')).toBeVisible()
    const test = screen.getByLabelText('Button test')
    expect(within(test).getByText('Options')).toBeVisible()
    await waitFor(() =>
      expect(within(test).getByText('✕').closest('span')).toHaveClass(
        'sh-set-pk--on',
      ),
    )
    expect(within(test).getByText('○').closest('span')).not.toHaveClass(
      'sh-set-pk--on',
    )
  })

  it('says the keyboard always works when no controller is in use', () => {
    renderPage(null)
    expect(screen.getByText('No controller in use')).toBeVisible()
    expect(screen.getByText(/The keyboard always works/)).toBeVisible()
  })

  it('saves the hint style, vibration, dead zone and hold ≡', async () => {
    const { save, saveUi } = renderPage(dualsense)
    const hints = await screen.findByRole('radiogroup', {
      name: 'Show hints as',
    })
    fireEvent.click(within(hints).getByRole('radio', { name: 'Xbox letters' }))
    await waitFor(() =>
      expect(saveUi).toHaveBeenLastCalledWith(
        expect.objectContaining({ hintStyle: 'xbox' }),
        expect.anything(),
      ),
    )
    fireEvent.click(screen.getByRole('switch', { name: 'Vibration' }))
    expect(save).toHaveBeenLastCalledWith(
      expect.objectContaining({ rumble: false }),
    )
    const deadZone = screen.getByRole('slider', { name: 'Stick dead zone' })
    expect(deadZone).toHaveAttribute('aria-valuetext', '30%')
    fireEvent.change(deadZone, { target: { value: '45' } })
    expect(save).toHaveBeenLastCalledWith(
      expect.objectContaining({ deadzone: 0.45 }),
    )
    fireEvent.click(
      screen.getByRole('switch', { name: 'Hold ≡ to open the power menu' }),
    )
    await waitFor(() =>
      expect(saveUi).toHaveBeenLastCalledWith(
        expect.objectContaining({ holdPowerMenu: false }),
        expect.anything(),
      ),
    )
  })
})

describe('hint style (D27)', () => {
  it('chooses the glyphs from the setting, or the detected pad when Automatic', () => {
    expect(hintGlyphs(dualsense, 'auto')).toEqual({
      showPad: true,
      model: 'dualsense',
    })
    expect(hintGlyphs(dualsense, 'xbox')).toEqual({
      showPad: true,
      model: 'xbox',
    })
    const xbox = {
      id: 'Xbox 360 Controller (XInput STANDARD GAMEPAD)',
      mapping: 'standard',
    }
    expect(hintGlyphs(xbox, 'playstation')).toEqual({
      showPad: true,
      model: 'dualsense',
    })
    expect(hintGlyphs(dualsense, 'keyboard').showPad).toBe(false)
    expect(hintGlyphs(undefined, 'xbox').showPad).toBe(false)
  })
})
