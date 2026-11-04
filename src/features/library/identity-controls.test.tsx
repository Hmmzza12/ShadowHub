import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { libraryIpc, type LibraryItem } from '@/lib/ipc'
import { MergeControls } from './merge-controls'
import { GameAssociations } from './game-associations'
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

it('saves a preferred association without launching and exposes per-source installation state', async () => {
  const prefer = vi.spyOn(libraryIpc, 'prefer').mockResolvedValue(undefined)
  const close = vi.fn()
  const unified: LibraryItem = {
    id: 'combined',
    title: 'Combined game',
    sources: games.flatMap((g) => g.sources),
    installations: [
      {
        gameSourceId: 'association-0',
        locationKey: 'local',
        state: 'installed',
      },
    ],
  }
  wrap(<GameAssociations game={unified} revision={11} onClose={close} />)
  fireEvent.click(screen.getByText('Sources and identity management'))
  expect(
    screen.getByRole('dialog', { name: 'Sources for Combined game' }),
  ).toBeVisible()
  expect(screen.getByText('Installed / owned')).toBeVisible()
  expect(screen.getByText('Not installed / owned')).toBeVisible()
  expect(
    screen.getByText(/Saving a preference does not launch a game/),
  ).toBeVisible()
  fireEvent.change(screen.getByLabelText('Preferred launch source'), {
    target: { value: 'association-1' },
  })
  await waitFor(() =>
    expect(prefer).toHaveBeenCalledWith('combined', 'association-1', 11),
  )
  await waitFor(() => expect(close).toHaveBeenCalled())
})

it('split requires association selection and confirmation and explains session ownership', async () => {
  const split = vi.spyOn(libraryIpc, 'split').mockResolvedValue('new-game')
  const close = vi.fn()
  const unified = {
    id: '0',
    title: 'First',
    installations: [],
    sources: games.flatMap((game) => game.sources),
  }
  wrap(<GameAssociations game={unified} revision={9} onClose={close} />)
  fireEvent.click(screen.getByText('Sources and identity management'))
  expect(
    screen.getByRole('button', { name: 'Split selected sources' }),
  ).toBeDisabled()
  expect(
    screen.getByText(
      /Existing play sessions and archived title conflicts stay with the original record/,
    ),
  ).toBeVisible()
  fireEvent.click(screen.getByLabelText('Separate Store 1 1'))
  fireEvent.click(
    screen.getByRole('button', { name: 'Split selected sources' }),
  )
  expect(split).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Confirm split' }))
  await waitFor(() =>
    expect(split).toHaveBeenCalledWith('0', ['association-1'], 9, true),
  )
  await waitFor(() => expect(close).toHaveBeenCalled())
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
