import { createMemoryHistory } from '@tanstack/react-router'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { setEventsLive } from '@/lib/app-events'
import { App } from './app'
import {
  libraryIpc,
  type LibraryItem,
  type LibraryPage,
  type SourceScanStatus,
} from '@/lib/ipc'

function item(index: number): LibraryItem {
  return {
    id: `game-${index.toString().padStart(5, '0')}`,
    title: `Game ${index.toString().padStart(5, '0')}`,
    sources: [
      {
        gameSourceId: `source-game-${index}`,
        externalId: String(index),
        sourceInstanceId: 'source-a',
        sourceTypeId: 'fake',
        sourceLabel: 'Local source',
        ownership: 'owned',
      },
    ],
    installations: [
      {
        gameSourceId: `source-game-${index}`,
        locationKey: 'default',
        state: index % 2 === 0 ? 'installed' : 'notInstalled',
      },
    ],
  }
}

function page(
  items: LibraryItem[],
  total = items.length,
  revision = 1,
): LibraryPage {
  return { items, total, revision }
}

function configureIpc(options?: {
  pages?: (offset: number, limit: number) => LibraryPage | Promise<LibraryPage>
  revision?: () => number | Promise<number>
  statuses?: () => SourceScanStatus[] | Promise<SourceScanStatus[]>
}) {
  const pageSpy = vi
    .spyOn(libraryIpc, 'page')
    .mockImplementation((offset, limit) =>
      Promise.resolve(options?.pages?.(offset, limit) ?? page([])),
    )
  vi.spyOn(libraryIpc, 'revision').mockImplementation(() =>
    Promise.resolve(options?.revision?.() ?? 1),
  )
  vi.spyOn(libraryIpc, 'sourceStatuses').mockImplementation(() =>
    Promise.resolve(options?.statuses?.() ?? []),
  )
  return { pageSpy }
}

function renderLibrary() {
  return render(
    <App history={createMemoryHistory({ initialEntries: ['/library'] })} />,
  )
}

describe('cached library route', () => {
  beforeEach(() => vi.restoreAllMocks())

  it('renders an empty cached library state', async () => {
    configureIpc()
    renderLibrary()
    expect(
      await screen.findByRole('heading', { name: 'No games yet' }),
    ).toBeVisible()
    // The sidebar marks the current list (Step 5.3 shell).
    expect(screen.getByRole('link', { name: /^All games/ })).toHaveAttribute(
      'aria-current',
      'page',
    )
  })

  it('renders populated items in stable backend order with generic source state', async () => {
    configureIpc({ pages: () => page([item(2), item(8), item(11)]) })
    renderLibrary()
    const cards = await screen.findAllByRole('article')
    expect(cards.map((card) => card.textContent)).toEqual([
      expect.stringContaining('Game 00002'),
      expect.stringContaining('Game 00008'),
      expect.stringContaining('Game 00011'),
    ])
    // One store and one save status per tile (Step 5.4).
    expect(cards[0]).toHaveTextContent('Local source · Local only')
    expect(cards[1]).toHaveTextContent('Local source · Local only')
  })

  it('shows cached games without waiting for a blocked source-status request', async () => {
    configureIpc({
      pages: () => page([item(1)]),
      statuses: () => new Promise<SourceScanStatus[]>(() => undefined),
    })
    renderLibrary()
    expect(
      await screen.findByRole('article', { name: /Game 00001/ }),
    ).toBeVisible()
  })

  it('shows a safe source warning while preserving cached games', async () => {
    configureIpc({
      pages: () => page([item(1)]),
      statuses: () => [
        {
          runId: 'run-1',
          sourceInstanceId: 'source-a',
          state: 'failed',
          completeness: 'unavailable',
          committedObservations: 0,
          committedBatches: 0,
          cancellationRequested: false,
          errorCode: 'SOURCE_ERROR',
          errorMessage: 'The source scan failed.',
        },
      ],
    })
    renderLibrary()
    expect(
      await screen.findByRole('article', { name: /Game 00001/ }),
    ).toBeVisible()
    expect(await screen.findByText(/couldn’t be refreshed\./)).toBeVisible()
    expect(screen.queryByText('The source scan failed.')).toBeNull()
  })

  it('renders a recoverable database error', async () => {
    configureIpc({
      pages: () => Promise.reject(new Error('private SQL detail')),
    })
    renderLibrary()
    expect(
      await screen.findByText('The library couldn’t be read.'),
    ).toBeVisible()
    expect(screen.queryByText('private SQL detail')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled()
  })

  it('virtualizes a 5000-game result instead of rendering thousands of nodes', async () => {
    configureIpc({
      pages: (offset, limit) =>
        page(
          Array.from({ length: Math.min(limit, 5_000 - offset) }, (_, index) =>
            item(offset + index),
          ),
          5_000,
        ),
    })
    renderLibrary()
    await screen.findByRole('article', { name: /Game 00000/ })
    expect(screen.getAllByRole('article').length).toBeLessThan(50)
  })

  it('supports horizontal arrow-key focus between visible cards', async () => {
    configureIpc({ pages: () => page([item(1), item(2)]) })
    renderLibrary()
    const cards = await screen.findAllByRole('article')
    cards[0]?.focus()
    fireEvent.keyDown(cards[0]!, { key: 'ArrowRight' })
    expect(cards[1]).toHaveFocus()
    fireEvent.keyDown(cards[1]!, { key: 'ArrowLeft' })
    expect(cards[0]).toHaveFocus()
  })

  it('scrolls the next card to the nearest edge and then focuses it, so the ring is never cut by the scroller (D74)', async () => {
    configureIpc({ pages: () => page([item(1), item(2)]) })
    renderLibrary()
    const cards = await screen.findAllByRole('article')
    const scroll = vi.fn()
    cards[1]!.scrollIntoView = scroll
    const focus = vi.spyOn(cards[1]!, 'focus')
    cards[0]?.focus()
    fireEvent.keyDown(cards[0]!, { key: 'ArrowRight' })
    expect(scroll).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest' })
    expect(focus).toHaveBeenCalledWith({ preventScroll: true })
    expect(scroll.mock.invocationCallOrder[0]!).toBeLessThan(
      focus.mock.invocationCallOrder[0]!,
    )
    expect(cards[1]).toHaveFocus()
  })

  it('requests the next bounded page near the loaded range', async () => {
    const { pageSpy } = configureIpc({
      pages: (offset, limit) =>
        page(
          Array.from({ length: Math.min(limit, 101 - offset) }, (_, index) =>
            item(offset + index),
          ),
          101,
        ),
    })
    renderLibrary()
    const region = await screen.findByRole('region', { name: 'Game library' })
    Object.defineProperty(region, 'scrollHeight', { value: 10_000 })
    Object.defineProperty(region, 'clientHeight', { value: 640 })
    // Near the end of the loaded rows.
    region.scrollTop = 9_000
    fireEvent.scroll(region)
    await waitFor(() =>
      expect(pageSpy).toHaveBeenCalledWith(100, 100, 'all', '', {
        sort: 'recent',
        installedOnly: false,
      }),
    )
  })

  it('does not poll while idle; a new revision shows once the window regains focus', async () => {
    let currentRevision = 1
    let pageCalls = 0
    configureIpc({
      pages: () => {
        pageCalls += 1
        return page([item(1)], 1, currentRevision)
      },
      revision: () => currentRevision,
    })
    renderLibrary()
    await waitFor(() => expect(pageCalls).toBeGreaterThanOrEqual(1))
    // As in the app, where the backend's events arrive.
    setEventsLive(true)
    // A poll timer armed before the events were live (the sidebar's counts, 2 s) fires once more
    // and then stays off; let it pass, then count.
    await new Promise((resolve) => setTimeout(resolve, 2_200))
    const revisions = vi.mocked(libraryIpc.revision).mock.calls.length
    currentRevision = 2
    await new Promise((resolve) => setTimeout(resolve, 2_200))
    expect(vi.mocked(libraryIpc.revision).mock.calls.length).toBe(revisions)
    const before = pageCalls
    // Changes made outside the app: one refresh when the window regains focus.
    act(() => {
      window.dispatchEvent(new Event('focus'))
    })
    await waitFor(() => expect(pageCalls).toBeGreaterThan(before), {
      timeout: 2_500,
    })
    setEventsLive(false)
  }, 10_000)
})
