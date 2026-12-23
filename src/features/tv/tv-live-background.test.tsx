import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ControllerContext } from '@/features/controller/controller-context'
import { emitAction } from '@/features/controller/input'
import { setMotionConditions } from '@/features/motion/motion'
import { defaultCouchSettings } from '@/lib/couch-ipc'
import { playIpc, type LaunchStatus } from '@/lib/ipc'
import { overviewIpc, type GameOverview } from '@/lib/overview-ipc'
import { REST, REVEAL, TvLiveBackground } from './tv-live-background'

let client: QueryClient
let launches: LaunchStatus[]
let overview: ReturnType<typeof vi.spyOn>
const video = () => document.querySelector('video')
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
const file = (id: string) => `https://video.steamstatic.com/${id}.mp4`

function screen(gameId: string, backgroundTrailers = true): ReactNode {
  return (
    <QueryClientProvider client={client}>
      <ControllerContext.Provider
        value={
          {
            settings: { ...defaultCouchSettings, backgroundTrailers },
          } as never
        }
      >
        <TvLiveBackground gameId={gameId} />
      </ControllerContext.Provider>
    </QueryClientProvider>
  )
}

describe('The live background', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    client = new QueryClient()
    launches = []
    HTMLMediaElement.prototype.play = vi.fn().mockResolvedValue(undefined)
    HTMLMediaElement.prototype.pause = vi.fn()
    HTMLMediaElement.prototype.load = vi.fn()
    vi.spyOn(playIpc, 'statuses').mockImplementation(async () => launches)
    overview = vi.spyOn(overviewIpc, 'get').mockImplementation(
      async (id: string) =>
        ({
          trailers: [
            { name: 'T', poster: null, mp4: file(id), webm: null, hls: null },
          ],
        }) as unknown as GameOverview,
    )
    setMotionConditions({ ignoreSystem: true, reduceMotion: false })
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('comes after a moment, muted, and shows once it moves', async () => {
    render(screen('a'))
    await wait(REST - 100)
    expect(overview).not.toHaveBeenCalled()
    await wait(200)
    expect(video()).toHaveAttribute('src', file('a'))
    expect(video()!.muted).toBe(true)
    const film = document.querySelector('.tv-live')!
    expect(film).not.toHaveAttribute('data-moving')
    fireEvent.playing(video()!)
    // Ready early, it waits for its moment.
    expect(film).not.toHaveAttribute('data-moving')
    await wait(REVEAL - REST - 100)
    expect(film).toHaveAttribute('data-moving')
  })

  it('goes past the opening of a trailer that is long enough', async () => {
    const view = render(screen('a'))
    await wait(REST + 100)
    Object.defineProperty(video()!, 'duration', { value: 90 })
    fireEvent.loadedMetadata(video()!)
    expect(video()!.currentTime).toBe(8)
    view.rerender(screen('b'))
    await wait(REST + 100)
    Object.defineProperty(video()!, 'duration', { value: 15 })
    fireEvent.loadedMetadata(video()!)
    expect(video()!.currentTime).toBe(0)
  })

  it('asks for nothing while a direction is held or pressed on at the end of a row', async () => {
    render(screen('a'))
    fireEvent.keyDown(window, { key: 'ArrowRight' })
    await wait(3000)
    expect(overview).not.toHaveBeenCalled()
    fireEvent.keyUp(window, { key: 'ArrowRight' })
    for (let press = 0; press < 5; press++) {
      await wait(400)
      act(() => emitAction('right'))
    }
    expect(overview).not.toHaveBeenCalled()
    await wait(REST + 100)
    expect(overview).toHaveBeenCalledTimes(1)
  })

  it('asks for nothing while games are passed, and stops at once for another game', async () => {
    const view = render(screen('a'))
    for (const id of ['b', 'c', 'd', 'e']) {
      await wait(400)
      view.rerender(screen(id))
    }
    expect(overview).not.toHaveBeenCalled()
    await wait(REST + 100)
    expect(overview).toHaveBeenCalledTimes(1)
    const old = video()!
    view.rerender(screen('f'))
    expect(video()).toBeNull()
    expect(old).not.toHaveAttribute('src')
    await wait(REST + 100)
    expect(document.querySelectorAll('video')).toHaveLength(1)
    expect(video()).toHaveAttribute('src', file('f'))
  })

  it('keeps the picture for a slow, broken or 4K trailer, and one without', async () => {
    const view = render(screen('a'))
    await wait(REST + 100)
    await wait(8000)
    expect(video()).toBeNull()
    view.rerender(screen('b'))
    await wait(REST + 100)
    fireEvent.error(video()!)
    expect(video()).toBeNull()
    view.rerender(screen('c'))
    await wait(REST + 100)
    Object.defineProperty(video()!, 'videoHeight', { value: 2160 })
    fireEvent.loadedMetadata(video()!)
    expect(video()).toBeNull()
    overview.mockResolvedValue(null as never)
    view.rerender(screen('d'))
    await wait(REST + 100)
    expect(video()).toBeNull()
  })

  it('is not there with the setting off, reduced motion, offline, or a hidden window', async () => {
    const view = render(screen('a', false))
    await wait(REST * 2)
    act(() => setMotionConditions({ reduceMotion: true }))
    view.rerender(screen('a'))
    await wait(REST * 2)
    act(() => setMotionConditions({ reduceMotion: false }))
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    act(() => void window.dispatchEvent(new Event('offline')))
    await wait(REST * 2)
    expect(overview).not.toHaveBeenCalled()
    online.mockReturnValue(true)
    act(() => void window.dispatchEvent(new Event('online')))
    await wait(REST + 100)
    expect(video()).not.toBeNull()
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    act(() => void document.dispatchEvent(new Event('visibilitychange')))
    expect(video()).toBeNull()
  })

  it('stops when a game starts', async () => {
    render(screen('a'))
    await wait(REST + 100)
    expect(video()).not.toBeNull()
    launches = [{ id: 'l', gameId: 'a', state: 'launching' } as LaunchStatus]
    await act(() => client.invalidateQueries({ queryKey: ['launch'] }))
    await wait(0)
    expect(video()).toBeNull()
  })
})
