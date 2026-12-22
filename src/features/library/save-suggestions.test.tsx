import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { toasts } from '@/features/feedback/toast-queue'
import { refreshFor } from '@/lib/app-events'
import { saveIpc, type SaveSuggestion } from '@/lib/save-ipc'
import { SaveSuggestions, SaveSuggestionsDialog } from './save-suggestions'

const folder = (
  gameId: string,
  gameTitle: string,
  account: number,
): SaveSuggestion => ({
  gameId,
  gameTitle,
  profile: `Steam account ${account}`,
  path: `\\\\?\\C:\\Synthetic\\userdata\\${account}\\${gameId}\\remote`,
  changedAt: Date.now() - 3 * 86_400_000,
  later: false,
})
let kept: SaveSuggestion[]
const show = (node: React.ReactNode) => {
  const client = new QueryClient()
  render(<QueryClientProvider client={client}>{node}</QueryClientProvider>)
  return client
}
beforeEach(() => {
  kept = [
    folder('10', 'Alpha Run', 111),
    folder('20', 'Beta Quest', 111),
    folder('20', 'Beta Quest', 222),
  ]
  vi.spyOn(saveIpc, 'suggestions').mockImplementation(() =>
    Promise.resolve(kept),
  )
  vi.spyOn(saveIpc, 'create')
  vi.spyOn(saveIpc, 'backup')
  vi.spyOn(saveIpc, 'approveSuggestions').mockImplementation((picks) => {
    kept = kept.filter((s) => !picks.some((p) => p.path === s.path))
    return Promise.resolve({ approved: picks.length, failed: [] })
  })
  vi.spyOn(saveIpc, 'suggestionsLater').mockImplementation((picks) => {
    kept = kept.map((s) =>
      picks.some((p) => p.path === s.path) ? { ...s, later: true } : s,
    )
    return Promise.resolve()
  })
})
afterEach(() => vi.restoreAllMocks())

it('shows one line for all games, and approves nothing until the person does, one by one', async () => {
  show(<SaveSuggestions shown />)
  expect(
    await screen.findByText('Save folders found for 2 games.'),
  ).toBeVisible()
  expect(screen.queryByRole('dialog')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Review' }))
  const list = await screen.findByRole('list', { name: 'Save folders found' })
  expect(within(list).getAllByRole('listitem')).toHaveLength(3)
  expect(
    within(list).getByText('C:\\Synthetic\\userdata\\222\\20\\remote'),
  ).toBeVisible()
  expect(saveIpc.approveSuggestions).not.toHaveBeenCalled()

  fireEvent.click(
    within(list).getByRole('button', {
      name: 'Approve: Beta Quest, Steam account 111',
    }),
  )
  expect(await screen.findByText(/1 save folder approved/)).toBeVisible()
  await waitFor(() =>
    expect(within(list).getAllByRole('listitem')).toHaveLength(2),
  )
  expect(saveIpc.approveSuggestions).toHaveBeenCalledTimes(1)
  expect(saveIpc.backup).not.toHaveBeenCalled()
})

it('approves all only after one confirmation', async () => {
  show(<SaveSuggestions shown />)
  fireEvent.click(await screen.findByRole('button', { name: 'Review' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Approve all 3…' }))
  const ask = await screen.findByRole('dialog', {
    name: 'Approve all 3 save folders?',
  })
  expect(saveIpc.approveSuggestions).not.toHaveBeenCalled()
  fireEvent.click(within(ask).getByRole('button', { name: 'Approve all' }))
  expect(await screen.findByText(/3 save folders approved/)).toBeVisible()
  expect(vi.mocked(saveIpc.approveSuggestions).mock.calls[0]![0]).toHaveLength(
    3,
  )
  expect(
    await screen.findByText('There is nothing left to review.'),
  ).toBeVisible()
})

it('goes away with "Not now", stays away, and comes back for a new game after a scan', async () => {
  vi.spyOn(toasts, 'done')
  const client = show(<SaveSuggestions shown />)
  fireEvent.click(await screen.findByRole('button', { name: 'Not now' }))
  await waitFor(() => expect(screen.queryByRole('status')).toBeNull())
  await refreshFor(client, 'scan')
  expect(screen.queryByRole('status')).toBeNull()
  kept = [...kept, folder('30', 'New Game', 111)]
  await refreshFor(client, 'scan')
  expect(
    await screen.findByText('Save folders found for 1 game.'),
  ).toBeVisible()
})

it('says in words why a folder was not approved, and Settings still lists the ones put off', async () => {
  kept = [{ ...kept[0]!, later: true }]
  vi.mocked(saveIpc.approveSuggestions).mockResolvedValue({
    approved: 0,
    failed: [{ gameId: '10', path: kept[0]!.path, code: 'save_path_missing' }],
  })
  show(<SaveSuggestionsDialog open withLater onClose={() => {}} />)
  expect(await screen.findByText(/you said Not now/)).toBeVisible()
  fireEvent.click(
    screen.getByRole('button', {
      name: 'Approve: Alpha Run, Steam account 111',
    }),
  )
  expect(await screen.findByRole('alert')).toHaveTextContent(
    '1 save folder not approved. This folder can’t be found.',
  )
})
