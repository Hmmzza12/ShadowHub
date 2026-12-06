import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { afterEach, expect, it } from 'vitest'
import { setEventsLive, stopIdlePolls } from './app-events'
import { setPollClient, whileBusy } from './poll'

afterEach(() => setEventsLive(false))

it('a poll armed before the backend events were live is cancelled when they are, not one poll later (C1)', async () => {
  const client = new QueryClient()
  setPollClient(client)
  let fetches = 0
  const observer = new QueryObserver(client, {
    queryKey: ['library', 'revision'],
    queryFn: async () => ++fetches,
    refetchInterval: whileBusy(40),
    retry: false,
  })
  const stop = observer.subscribe(() => {})
  // Events are not known to arrive yet: it polls.
  await new Promise((resolve) => setTimeout(resolve, 200))
  expect(fetches).toBeGreaterThanOrEqual(3)
  // They are: the timer is cancelled at once, and nothing re-arms it while idle.
  setEventsLive(true)
  stopIdlePolls(client)
  const settled = fetches
  await new Promise((resolve) => setTimeout(resolve, 300))
  expect(fetches).toBe(settled)
  stop()
  setPollClient(null)
})
