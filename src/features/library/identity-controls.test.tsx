import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { libraryIpc, type LibraryItem } from '@/lib/ipc'
import { MergeControls } from './merge-controls'
import { LibraryGrid } from './virtual-library-grid'

afterEach(() => vi.restoreAllMocks())

it('shows one tile per game, with one store and the count of the others', () => {
  const open = vi.fn()
  const check = vi.fn()
  const unified: LibraryItem = {
    id: 'combined',
    title: 'Combined game',
    saveStatus: 'backed_up',
    installations: [
      {
        gameSourceId: 'association-0',
        locationKey: 'local',
        state: 'installed',
      },
    ],
    sources: [
      ...games.flatMap((g) => g.sources),
      {
        gameSourceId: 'third',
        externalId: '3',
        sourceInstanceId: 'third',
        sourceTypeId: 'third',
        sourceLabel: 'Third store',
        ownership: 'unknown',
      },
    ],
  }
  wrap(
    <LibraryGrid
      items={[unified]}
      total={1}
      hasNextPage={false}
      isFetchingNextPage={false}
      fetchNextPage={vi.fn()}
      onOpen={open}
      onToggleCheck={check}
    />,
  )
  const tile = screen.getByRole('article', { name: /Combined game/ })
  expect(screen.getAllByRole('article')).toHaveLength(1)
  expect(tile).toHaveTextContent('Store 0 +2 · Backed up')
  // Every store stays one step away: Enter opens the details with all of them.
  fireEvent.keyDown(tile, { key: 'Enter' })
  expect(open).toHaveBeenCalledWith(unified)
  fireEvent.keyDown(tile, { key: ' ' })
  expect(check).toHaveBeenCalledWith(unified)
})

const games: LibraryItem[] = ['First', 'Second'].map((title, i) => ({
  id: String(i),
  title,
  sources: [
    {
      sourceInstanceId: `source-${i}`,
      gameSourceId: `association-${i}`,
      externalId: String(i),
      sourceTypeId: 'fake',
      sourceLabel: `Store ${i}`,
      ownership: 'owned',
    },
  ],
  installations: [],
}))
function wrap(node: React.ReactNode) {
  return render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      {node}
    </QueryClientProvider>,
  )
}

it('manual merge names the records and requires a second explicit confirmation', async () => {
  const merge = vi.spyOn(libraryIpc, 'merge').mockResolvedValue('0')
  const clear = vi.fn()
  wrap(<MergeControls selected={games} revision={7} onClear={clear} />)
  fireEvent.click(screen.getByRole('button', { name: 'Merge selected games' }))
  expect(merge).not.toHaveBeenCalled()
  expect(screen.getByText('First (Store 0)')).toBeVisible()
  expect(screen.getByText('Second (Store 1)')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Confirm merge' }))
  await waitFor(() => expect(merge).toHaveBeenCalledWith(['0', '1'], 7, true))
  await waitFor(() => expect(clear).toHaveBeenCalled())
})

it('manual merge cancellation writes nothing and stale errors retain the selection', async () => {
  const merge = vi
    .spyOn(libraryIpc, 'merge')
    .mockRejectedValue(
      'The library changed. Refresh the selection and try again.',
    )
  wrap(<MergeControls selected={games} revision={7} onClear={vi.fn()} />)
  fireEvent.click(screen.getByRole('button', { name: 'Merge selected games' }))
  fireEvent.click(screen.getByRole('button', { name: 'Cancel merge' }))
  expect(merge).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Merge selected games' }))
  fireEvent.click(screen.getByRole('button', { name: 'Confirm merge' }))
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'The library changed',
  )
  expect(screen.getByText('First (Store 0)')).toBeVisible()
})
