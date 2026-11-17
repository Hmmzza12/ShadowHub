import { QueryClient } from '@tanstack/react-query'
import { afterEach, expect, it, vi } from 'vitest'

const handlers: ((event: { payload: string }) => void)[] = []
vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(
    async (_name: string, handler: (event: { payload: string }) => void) => {
      handlers.push(handler)
      return () => {}
    },
  ),
}))

const { eventsLive, subscribeAppEvents } = await import('./app-events')

afterEach(() => {
  handlers.length = 0
  vi.useRealTimers()
})

it('refreshes only the screens a backend event names, and goes live', async () => {
  const client = new QueryClient()
  const spy = vi.spyOn(client, 'invalidateQueries')
  const stop = subscribeAppEvents(client)
  await vi.waitFor(() => expect(eventsLive()).toBe(true))
  handlers[0]!({ payload: 'saves' })
  expect(spy.mock.calls.map(([filters]) => filters?.queryKey)).toEqual([
    ['saves'],
    ['library'],
  ])
  spy.mockClear()
  handlers[0]!({ payload: 'something-else' })
  expect(spy).not.toHaveBeenCalled()
  stop()
  expect(eventsLive()).toBe(false)
})

it('refreshes everything once when the window regains focus, not on every focus event', async () => {
  const client = new QueryClient()
  const spy = vi.spyOn(client, 'invalidateQueries')
  const stop = subscribeAppEvents(client)
  window.dispatchEvent(new Event('focus'))
  window.dispatchEvent(new Event('focus'))
  expect(spy).toHaveBeenCalledTimes(1)
  expect(spy).toHaveBeenCalledWith()
  stop()
})
