import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { metadataIpc } from '@/lib/metadata-ipc'
import { CachedArtwork } from './cached-artwork'

afterEach(() => vi.restoreAllMocks())

describe('CachedArtwork', () => {
  it('asks for four images at a time, the rest wait their turn', async () => {
    const waiting: (() => void)[] = []
    const image = vi
      .spyOn(metadataIpc, 'image')
      .mockImplementation(
        () =>
          new Promise<ArrayBuffer>((resolve) =>
            waiting.push(() => resolve(new ArrayBuffer(8))),
          ),
      )
    render(
      <QueryClientProvider client={new QueryClient()}>
        {Array.from({ length: 10 }, (_, n) => (
          <CachedArtwork key={n} id={`art-${n}`} alt={`Game ${n}`} />
        ))}
      </QueryClientProvider>,
    )
    await waitFor(() => expect(image).toHaveBeenCalledTimes(4))
    // Nothing more is asked while four are out.
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(image).toHaveBeenCalledTimes(4)
    waiting.shift()!()
    await waitFor(() => expect(image).toHaveBeenCalledTimes(5))
    expect(image.mock.calls.map(([id]) => id)).toEqual([
      'art-0',
      'art-1',
      'art-2',
      'art-3',
      'art-4',
    ])
    // Let the rest finish so nothing is left hanging.
    while (waiting.length || image.mock.calls.length < 10) {
      waiting.shift()?.()
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
  })

  it('asks for nothing for a tile that left before its turn', async () => {
    const waiting: (() => void)[] = []
    const image = vi
      .spyOn(metadataIpc, 'image')
      .mockImplementation(
        () =>
          new Promise<ArrayBuffer>((resolve) =>
            waiting.push(() => resolve(new ArrayBuffer(8))),
          ),
      )
    const client = new QueryClient()
    const tiles = (ids: string[]) => (
      <QueryClientProvider client={client}>
        {ids.map((id) => (
          <CachedArtwork key={id} id={id} alt={id} />
        ))}
      </QueryClientProvider>
    )
    const first = Array.from({ length: 6 }, (_, n) => `late-${n}`)
    const view = render(tiles(first))
    await waitFor(() => expect(image).toHaveBeenCalledTimes(4))
    // Scrolled away: the last two tiles unmount while they are still queued.
    view.rerender(tiles(first.slice(0, 4)))
    while (waiting.length) {
      waiting.shift()!()
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(image).toHaveBeenCalledTimes(4)
  })
  it('asks again for a tile that left before its turn and came back (A1)', async () => {
    const waiting: (() => void)[] = []
    const image = vi
      .spyOn(metadataIpc, 'image')
      .mockImplementation(
        () =>
          new Promise<ArrayBuffer>((resolve) =>
            waiting.push(() => resolve(new ArrayBuffer(8))),
          ),
      )
    const client = new QueryClient()
    const tiles = (ids: string[]) => (
      <QueryClientProvider client={client}>
        {ids.map((id) => (
          <CachedArtwork key={id} id={id} alt={id} />
        ))}
      </QueryClientProvider>
    )
    const busy = ['busy-0', 'busy-1', 'busy-2', 'busy-3']
    const view = render(tiles([...busy, 'back']))
    await waitFor(() => expect(image).toHaveBeenCalledTimes(4))
    // The fifth tile leaves while it waits; the four in flight finish; its turn comes and goes.
    view.rerender(tiles(busy))
    while (waiting.length) {
      waiting.shift()!()
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    expect(image).toHaveBeenCalledTimes(4)
    // It comes back (returning to a screen): the picture is asked for, not kept as nothing.
    view.rerender(tiles([...busy, 'back']))
    await waitFor(() => expect(image).toHaveBeenCalledWith('back'))
    waiting.shift()?.()
    await waitFor(() =>
      expect(view.container.querySelectorAll('img').length).toBeGreaterThan(0),
    )
  })
})
