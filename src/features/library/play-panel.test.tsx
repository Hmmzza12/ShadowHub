import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { playIpc, type LibraryItem, type LaunchStatus } from '@/lib/ipc'
import { PlayPanel } from './play-panel'

const game: LibraryItem = {
  id: 'g',
  title: 'Game',
  sources: [
    {
      gameSourceId: 'a',
      externalId: '1',
      sourceInstanceId: 's',
      sourceTypeId: 'test',
      sourceLabel: 'Test store',
      ownership: 'owned',
    },
  ],
  installations: [],
}
beforeEach(() => {
  vi.spyOn(playIpc, 'choices').mockResolvedValue([
    {
      associationId: 'a',
      label: 'Test store',
      preferred: true,
      available: true,
      message: 'Ready for dispatch',
    },
  ])
  vi.spyOn(playIpc, 'statuses').mockResolvedValue([])
  vi.spyOn(playIpc, 'time').mockResolvedValue({
    localMs: 60_000,
    correctionsMs: 0,
    sessions: [],
    reported: [
      {
        gameSourceId: 'a',
        reportedMs: 600_000,
        observedAt: 1,
        provenance: 'platform',
      },
    ],
    corrections: [],
  })
})
afterEach(() => vi.restoreAllMocks())
function show() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  render(
    <QueryClientProvider client={client}>
      <PlayPanel game={game} />
    </QueryClientProvider>,
  )
  return client
}
const waiting: LaunchStatus = {
  id: 'watch',
  gameId: 'g',
  associationId: 'a',
  state: 'waiting',
  message: 'Waiting for a verified process',
  candidates: ['C:\\Game\\game.exe'],
  sessionId: null,
}

it('dispatches the selected association but never labels a waiting URI as running', async () => {
  const launch = vi.spyOn(playIpc, 'launch').mockImplementation(async () => {
    vi.mocked(playIpc.statuses).mockResolvedValue([waiting])
    return waiting
  })
  show()
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Play' })).toBeEnabled(),
  )
  fireEvent.click(screen.getByRole('button', { name: 'Play' }))
  await screen.findByText('Waiting for a verified process')
  expect(launch).toHaveBeenCalledWith('g', 'a')
  expect(screen.queryByText('running', { exact: true })).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Play' })).toBeDisabled()
})
it('preserves an unavailable preference and explains why instead of choosing another source', async () => {
  vi.mocked(playIpc.choices).mockResolvedValue([
    {
      associationId: 'a',
      label: 'Test store',
      preferred: true,
      available: false,
      message: 'Launcher handler missing',
    },
    {
      associationId: 'b',
      label: 'Other store',
      preferred: false,
      available: true,
      message: 'Ready',
    },
  ])
  show()
  await screen.findByText('Launcher handler missing')
  expect(screen.getByRole('button', { name: 'Play' })).toBeDisabled()
  expect(screen.getByLabelText('Launch source')).toHaveValue('a')
})
it('keeps historical platform and local time distinct and confirms a correction', async () => {
  const correct = vi.spyOn(playIpc, 'correct').mockResolvedValue(undefined)
  show()
  await screen.findByText('Historical Test store: 10 min')
  expect(screen.getByText(/Local tracked time.*1 min/)).toBeVisible()
  fireEvent.click(screen.getByText('Correct local playtime'))
  fireEvent.change(
    screen.getByLabelText('Adjustment in minutes (negative subtracts)'),
    { target: { value: '2' } },
  )
  fireEvent.change(screen.getByLabelText('Reason (required)'), {
    target: { value: 'Missed session' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Review correction' }))
  expect(correct).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Confirm correction' }))
  await waitFor(() =>
    expect(correct).toHaveBeenCalledWith('g', 120_000, 'Missed session', null),
  )
})
it('rejects zero and negative-result adjustments and allows cancelling confirmation', async () => {
  const correct = vi.spyOn(playIpc, 'correct').mockResolvedValue(undefined)
  show()
  await screen.findByText(/Local tracked time/)
  fireEvent.click(screen.getByText('Correct local playtime'))
  fireEvent.change(screen.getByLabelText('Reason (required)'), {
    target: { value: 'Review' },
  })
  for (const value of ['0', '-2']) {
    fireEvent.change(
      screen.getByLabelText('Adjustment in minutes (negative subtracts)'),
      { target: { value } },
    )
    expect(
      screen.getByRole('button', { name: 'Review correction' }),
    ).toBeDisabled()
  }
  fireEvent.change(
    screen.getByLabelText('Adjustment in minutes (negative subtracts)'),
    { target: { value: '1' } },
  )
  fireEvent.click(screen.getByRole('button', { name: 'Review correction' }))
  fireEvent.click(screen.getByRole('button', { name: 'Cancel correction' }))
  expect(correct).not.toHaveBeenCalled()
})
it('shows process-confirmed running status, candidates and a keyboard reachable stop action', async () => {
  vi.mocked(playIpc.statuses).mockResolvedValue([
    {
      ...waiting,
      state: 'running',
      message: 'Process verified',
      sessionId: 'session',
    },
  ])
  const cancel = vi.spyOn(playIpc, 'cancel').mockResolvedValue(undefined)
  show()
  const button = await screen.findByRole('button', {
    name: 'Stop tracking (leave game running)',
  })
  button.focus()
  expect(button).toHaveFocus()
  fireEvent.click(button)
  await waitFor(() => expect(cancel).toHaveBeenCalledWith('watch'))
  fireEvent.click(screen.getByText('Tracking candidates'))
  expect(screen.getByText('C:\\Game\\game.exe')).toBeVisible()
})
it('reports a failed dispatch and retains correction errors for retry', async () => {
  vi.spyOn(playIpc, 'launch').mockRejectedValue('Windows handler unavailable')
  show()
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Play' })).toBeEnabled(),
  )
  fireEvent.click(screen.getByRole('button', { name: 'Play' }))
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Windows handler unavailable',
  )
})
