import { render } from '@testing-library/react'
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { playIpc, type LaunchStatus } from '@/lib/ipc'
import { useOpenOnConnect } from './open-on-connect'

let tell: (() => void) | null = null
vi.mock('@tauri-apps/api/event', () => ({
  listen: (name: string, handler: () => void) => {
    if (name === 'shadow:controller') tell = handler
    return Promise.resolve(() => {
      tell = null
    })
  },
}))

const open = vi.fn()
let launches: LaunchStatus[]
function Host({ enabled = true }: { enabled?: boolean }) {
  useOpenOnConnect(enabled, open)
  return null
}
const connect = () => act(async () => tell?.())
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))

beforeEach(() => {
  vi.useFakeTimers()
  open.mockClear()
  launches = []
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  vi.spyOn(playIpc, 'statuses').mockImplementation(async () => launches)
})
afterEach(() => {
  document.body.innerHTML = ''
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('opens Shadow Mode once for each connection', async () => {
  render(<Host />)
  await connect()
  expect(open).toHaveBeenCalledTimes(1)
  // The same controller, said twice.
  await wait(500)
  await connect()
  expect(open).toHaveBeenCalledTimes(1)
  await wait(5000)
  expect(open).toHaveBeenCalledTimes(1)
  await connect()
  expect(open).toHaveBeenCalledTimes(2)
})

it('stays on the desktop when it is off, or Shadow Mode is open', async () => {
  render(<Host enabled={false} />)
  await connect()
  expect(open).not.toHaveBeenCalled()
})

it('does not open over another window, a game, typing or a question', async () => {
  render(<Host />)
  vi.mocked(document.hasFocus).mockReturnValue(false)
  await connect()
  vi.mocked(document.hasFocus).mockReturnValue(true)
  await wait(5000)
  for (const state of ['launching', 'waiting', 'running']) {
    launches = [{ id: 'l', gameId: 'g', state } as LaunchStatus]
    await connect()
    await wait(5000)
  }
  launches = []
  const field = document.body.appendChild(document.createElement('input'))
  field.focus()
  await connect()
  await wait(5000)
  field.remove()
  const dialog = document.body.appendChild(document.createElement('dialog'))
  dialog.open = true
  await connect()
  await wait(5000)
  expect(open).not.toHaveBeenCalled()
  dialog.remove()
  await connect()
  expect(open).toHaveBeenCalledTimes(1)
})

it('does not take a controller that was there at the start for a new one', async () => {
  render(<Host />)
  const page = () =>
    act(async () => void window.dispatchEvent(new Event('gamepadconnected')))
  // The first press of a button: the page is told about both controllers at once.
  await wait(60_000)
  await page()
  await page()
  expect(open).not.toHaveBeenCalled()
  // Later one was off and on again.
  await wait(10_000)
  await page()
  expect(open).toHaveBeenCalledTimes(1)
})
