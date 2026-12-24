import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { saveIpc } from '@/lib/save-ipc'
import { GameSaveStatus } from './save-status'

afterEach(() => vi.restoreAllMocks())

it('says "Save folder missing" only for the game whose folder in use is gone', async () => {
  vi.spyOn(saveIpc, 'missingFolders').mockResolvedValue([
    { rootId: 'r1', gameId: 'gone', active: true },
    // A folder it is no longer backed up from doesn't matter.
    { rootId: 'r2', gameId: 'moved', active: false },
  ])
  render(
    <QueryClientProvider client={new QueryClient()}>
      {['gone', 'moved', 'fine'].map((id) => (
        <p key={id} data-testid={id}>
          <GameSaveStatus
            game={{ id, saveStatus: 'backed_up' }}
            store="Steam"
          />
        </p>
      ))}
    </QueryClientProvider>,
  )
  expect(await screen.findByText(/Save folder missing/)).toBeVisible()
  expect(screen.getByTestId('gone')).toHaveTextContent(
    'Steam · Save folder missing',
  )
  for (const id of ['moved', 'fine'])
    expect(screen.getByTestId(id)).toHaveTextContent('Steam · Backed up')
  expect(saveIpc.missingFolders).toHaveBeenCalledTimes(1)
})
