import { act, render } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { expect, it, vi } from 'vitest'
import { couchIpc, defaultCouchSettings } from '@/lib/couch-ipc'
import { ControllerProvider } from './controller-provider'
import { ControllerRuntime } from './runtime'

it('suspends input on blur/hidden and removes lifecycle listeners on unmount', () => {
  vi.spyOn(couchIpc, 'state').mockResolvedValue({
    fullscreen: false,
    preferences: defaultCouchSettings,
  })
  const previous = Object.getOwnPropertyDescriptor(navigator, 'getGamepads')
  Object.defineProperty(navigator, 'getGamepads', {
    configurable: true,
    value: () => [],
  })
  const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  const start = vi
    .spyOn(ControllerRuntime.prototype, 'start')
    .mockImplementation(() => {})
  const stop = vi
    .spyOn(ControllerRuntime.prototype, 'stop')
    .mockImplementation(() => {})
  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <ControllerProvider>
        <p>Fixture</p>
      </ControllerProvider>
    </QueryClientProvider>,
  )
  expect(start).toHaveBeenCalledTimes(1)
  focus.mockReturnValue(false)
  act(() => window.dispatchEvent(new Event('blur')))
  expect(stop).toHaveBeenCalledTimes(1)
  focus.mockReturnValue(true)
  act(() => window.dispatchEvent(new Event('focus')))
  expect(start).toHaveBeenCalledTimes(2)
  hidden.mockReturnValue(true)
  act(() => document.dispatchEvent(new Event('visibilitychange')))
  expect(stop).toHaveBeenCalledTimes(2)
  view.unmount()
  expect(stop).toHaveBeenCalledTimes(3)
  act(() => window.dispatchEvent(new Event('focus')))
  expect(stop).toHaveBeenCalledTimes(3)
  vi.restoreAllMocks()
  if (previous) Object.defineProperty(navigator, 'getGamepads', previous)
  else Reflect.deleteProperty(navigator, 'getGamepads')
})

it('calls browser timer cancellation with the Window receiver', () => {
  vi.spyOn(couchIpc, 'state').mockResolvedValue({
    fullscreen: false,
    preferences: defaultCouchSettings,
  })
  const previous = Object.getOwnPropertyDescriptor(navigator, 'getGamepads')
  Object.defineProperty(navigator, 'getGamepads', {
    configurable: true,
    value: () => [],
  })
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  const original = window.clearTimeout
  const receivers: unknown[] = []
  const clear = vi.spyOn(window, 'clearTimeout').mockImplementation(function (
    this: Window,
    handle,
  ) {
    receivers.push(this)
    original.call(window, handle)
  })
  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <ControllerProvider>
        <p>Fixture</p>
      </ControllerProvider>
    </QueryClientProvider>,
  )
  view.unmount()
  expect(clear).toHaveBeenCalled()
  expect(receivers).toContain(window)
  vi.restoreAllMocks()
  if (previous) Object.defineProperty(navigator, 'getGamepads', previous)
  else Reflect.deleteProperty(navigator, 'getGamepads')
})
