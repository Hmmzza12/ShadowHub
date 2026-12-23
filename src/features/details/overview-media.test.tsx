import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setMotionConditions } from '@/features/motion/motion'
import { playIpc, type LaunchStatus } from '@/lib/ipc'
import type { GameOverview } from '@/lib/overview-ipc'
import { OverviewMedia } from './overview-media'

const overview = {
  trailers: [
    {
      name: 'Launch trailer',
      poster: null,
      mp4: 'https://video.steamstatic.com/1/movie_max.mp4',
      webm: null,
      hls: null,
    },
  ],
  screenshots: [],
  requirements: { minimum: [], recommended: [] },
  languages: [],
  controller: null,
} as GameOverview

let launches: LaunchStatus[]
let client: QueryClient
let play: ReturnType<typeof vi.fn>
let pause: ReturnType<typeof vi.fn>
const video = () => document.querySelector('video')
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))

function open() {
  return render(
    <QueryClientProvider client={client}>
      <OverviewMedia overview={overview} />
    </QueryClientProvider>,
  )
}

describe('The trailer on the game page', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    launches = []
    client = new QueryClient()
    play = vi.fn().mockResolvedValue(undefined)
    pause = vi.fn()
    HTMLMediaElement.prototype.play = play as never
    HTMLMediaElement.prototype.pause = pause as never
    HTMLMediaElement.prototype.load = vi.fn()
    vi.spyOn(playIpc, 'statuses').mockImplementation(async () => launches)
    // Motion is on here, as it is in the app by default.
    setMotionConditions({ ignoreSystem: true, reduceMotion: false })
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('starts by itself without sound, and the sound button turns it on', async () => {
    open()
    expect(video()).toBeNull()
    await wait(1000)
    expect(video()).toHaveAttribute('src', overview.trailers[0]!.mp4)
    expect(video()!.muted).toBe(true)
    expect(play).toHaveBeenCalled()
    // From its beginning, unlike the one behind a game in Shadow Mode.
    Object.defineProperty(video()!, 'duration', { value: 90 })
    fireEvent.loadedMetadata(video()!)
    expect(video()!.currentTime).toBe(0)
    fireEvent.click(screen.getByRole('button', { name: 'Turn sound on' }))
    expect(video()!.muted).toBe(false)
    expect(screen.getByRole('button', { name: 'Turn sound off' })).toBeVisible()
  })

  it('goes on, with its sound, when the page around it is drawn again', async () => {
    const page = open()
    await wait(1000)
    fireEvent.click(screen.getByRole('button', { name: 'Turn sound on' }))
    play.mockClear()
    pause.mockClear()
    page.rerender(
      <QueryClientProvider client={client}>
        <OverviewMedia overview={{ ...overview }} />
      </QueryClientProvider>,
    )
    expect(pause).not.toHaveBeenCalled()
    expect(play).not.toHaveBeenCalled()
    expect(video()!.muted).toBe(false)
  })

  it('stops when the page is left, and its download with it', async () => {
    const page = open()
    await wait(1000)
    const element = video()!
    page.unmount()
    expect(pause).toHaveBeenCalled()
    expect(element).not.toHaveAttribute('src')
  })

  it('stops when a game starts and does not start again by itself', async () => {
    open()
    await wait(1000)
    launches = [{ id: 'l', gameId: 'g', state: 'waiting' } as LaunchStatus]
    await act(() => client.invalidateQueries())
    await wait(0)
    expect(video()).toBeNull()
    launches = []
    await act(() => client.invalidateQueries())
    await wait(2000)
    expect(video()).toBeNull()
    expect(
      screen.getByRole('button', { name: 'Play Launch trailer' }),
    ).toBeVisible()
  })

  it('does not start with reduced motion or offline, but plays with sound when asked', async () => {
    setMotionConditions({ reduceMotion: true })
    open()
    await wait(2000)
    expect(video()).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Play Launch trailer' }))
    expect(video()!.muted).toBe(false)
    setMotionConditions({ reduceMotion: false })
  })

  it('does not start offline', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    open()
    await wait(2000)
    expect(video()).toBeNull()
  })

  it('waits while the window is hidden', async () => {
    open()
    await wait(1000)
    Object.defineProperty(video()!, 'paused', { value: false })
    pause.mockClear()
    play.mockClear()
    const state = vi.spyOn(document, 'visibilityState', 'get')
    state.mockReturnValue('hidden')
    act(() => void document.dispatchEvent(new Event('visibilitychange')))
    expect(pause).toHaveBeenCalled()
    state.mockReturnValue('visible')
    act(() => void document.dispatchEvent(new Event('visibilitychange')))
    expect(play).toHaveBeenCalled()
  })

  it('goes back to the picture when the trailer cannot be played', async () => {
    open()
    await wait(1000)
    fireEvent.error(video()!)
    expect(video()).toBeNull()
  })
})
