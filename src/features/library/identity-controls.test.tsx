import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { libraryIpc, type LibraryItem } from '@/lib/ipc'
import { MergeControls } from './merge-controls'

afterEach(() => vi.restoreAllMocks())
const games: LibraryItem[] = ['First', 'Second'].map((title, i) => ({
  id: String(i),
  title,
  sources: [
    {
      sourceInstanceId: `source-${i}`,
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
