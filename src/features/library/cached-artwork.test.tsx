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
  it('stands in as the picture’s colour while it is on its way, and shows the fallback only when there is no picture (D75)', async () => {
    const waiting: (() => void)[] = []
    vi.spyOn(metadataIpc, 'image').mockImplementation(
      () =>
        new Promise<ArrayBuffer>((resolve) =>
          waiting.push(() => resolve(new ArrayBuffer(8))),
        ),
    )
    const client = new QueryClient()
    const view = render(
      <QueryClientProvider client={client}>
        <CachedArtwork
          id="cover-1"
          alt=""
          skeleton
          tint="#112233"
          fallback={<span data-testid="title-tile" />}
        />
        <CachedArtwork
          id={null}
          alt=""
          skeleton
          tint="#112233"
          fallback={<span data-testid="no-cover" />}
        />
      </QueryClientProvider>,
    )
    // The cover is on its way: its colour, not the title tile.
    const block =
      view.container.querySelector<HTMLElement>('.artwork-skeleton')!
    expect(block).toHaveStyle({ background: '#112233' })
    expect(view.queryByTestId('title-tile')).toBeNull()
    // A game with no cover at all has the title tile at once.
    expect(view.getByTestId('no-cover')).toBeInTheDocument()
    waiting.shift()?.()
    await waitFor(() =>
      expect(view.container.querySelector('img')).not.toBeNull(),
    )
    expect(view.container.querySelector('.artwork-skeleton')).toBeNull()
  })

  it('draws a picture at the same address every time, so a tile that comes back paints what is already decoded (D75)', async () => {
    const create = vi.spyOn(URL, 'createObjectURL')
    vi.spyOn(metadataIpc, 'image').mockResolvedValue(new ArrayBuffer(8))
    const client = new QueryClient()
    const tile = (
      <QueryClientProvider client={client}>
        <CachedArtwork id="same-cover" alt="Cover" />
      </QueryClientProvider>
    )
    const first = render(tile)
    const src = (await first.findByAltText('Cover')).getAttribute('src')
    expect(src).toMatch(/^blob:/)
    first.unmount()
    // The tile scrolled away and came back: the bytes are still in the cache, and the address is the same.
    const again = render(tile)
    expect((await again.findByAltText('Cover')).getAttribute('src')).toBe(src)
    expect(create).toHaveBeenCalledTimes(1)
  })
})
