import { QueryClient } from '@tanstack/react-query'
import { afterEach, expect, it } from 'vitest'
import { setEventsLive } from './app-events'
import { appBusy, setPollClient, whileBusy } from './poll'

afterEach(() => {
  setPollClient(null)
  setEventsLive(false)
})

it('does not poll while idle once backend events arrive; polls during a scan, a launch or a job', () => {
  const client = new QueryClient()
  setPollClient(client)
  setEventsLive(true)
  const poll = whileBusy(2000)
  expect(appBusy()).toBe(false)
  expect(poll()).toBe(false)

  client.setQueryData(['sources', 'scan-statuses'], [{ state: 'completed' }])
  // A game that is playing is announced by the backend when it ends: no polling meanwhile.
  client.setQueryData(['launch', 'statuses'], [{ state: 'running' }])
  client.setQueryData(['metadata', 'progress'], { running: false })
  client.setQueryData(['artwork', 'progress'], {
    done: 5,
    total: 5,
    paused: false,
  })
  expect(poll()).toBe(false)

  client.setQueryData(['sources', 'scan-statuses'], [{ state: 'running' }])
  expect(poll()).toBe(2000)
  client.setQueryData(['sources', 'scan-statuses'], [])

  client.setQueryData(['launch', 'statuses'], [{ state: 'launching' }])
  expect(poll()).toBe(2000)
  client.setQueryData(['launch', 'statuses'], [])

  client.setQueryData(['metadata', 'progress'], { running: true })
  expect(poll()).toBe(2000)
  client.setQueryData(['metadata', 'progress'], { running: false })

  client.setQueryData(['artwork', 'progress'], {
    done: 2,
    total: 5,
    paused: false,
  })
  expect(poll()).toBe(2000)
  // A paused artwork queue is not activity.
  client.setQueryData(['artwork', 'progress'], {
    done: 2,
    total: 5,
    paused: true,
  })
  expect(poll()).toBe(false)
})

it('keeps the old polling rate while backend events are not known to arrive', () => {
  setPollClient(new QueryClient())
  expect(whileBusy(2000)()).toBe(2000)
})
