import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { RestorePoints } from './restore-points'
import { cloudIpc as ipc, type CloudPins } from '@/lib/cloud-ipc'
import { saveIpc, type SaveView } from '@/lib/save-ipc'

const view = {
  profiles: [
    {
      profile: {
        id: 'profile',
        gameId: 'game',
        gameSourceId: null,
        name: 'Default',
        active: true,
        autoBackup: true,
        createdAt: 1,
      },
      roots: [],
      history: [],
      bytes: 0,
    },
  ],
  jobs: [],
  settings: { autoBackup: true, keepLatest: 10, dailyDays: 30, capBytes: null },
  totalBytes: 0,
  storedBytes: null,
  busy: false,
  gameTitles: {},
} as unknown as SaveView
const pin = {
  snapshotId: 'snap',
  profileId: 'profile',
  gameTitle: 'Hades',
  label: 'Before final boss',
  capturedAt: Date.UTC(2026, 9, 12),
  pinnedAt: Date.UTC(2026, 9, 12),
  thisPc: false,
}
afterEach(() => vi.restoreAllMocks())
function show(pins: CloudPins | string) {
  if (typeof pins === 'string') vi.spyOn(ipc, 'pins').mockRejectedValue(pins)
  else vi.spyOn(ipc, 'pins').mockResolvedValue(pins)
  vi.spyOn(saveIpc, 'view').mockResolvedValue(view)
  return render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <RestorePoints gameId="game" />
    </QueryClientProvider>,
  )
}

it('lists only this game’s restore points and creates a named one with Plus', async () => {
  show({
    pins: [pin, { ...pin, snapshotId: 'other', profileId: 'elsewhere' }],
    readOnly: false,
  })
  const create = vi.spyOn(ipc, 'pinCreate').mockResolvedValue('new')
  const list = await screen.findByRole('list', {
    name: 'Restore points for this game',
  })
  expect(list.querySelectorAll('li')).toHaveLength(1)
  expect(list.textContent).toContain('Before final boss')
  expect(list.textContent).toContain('from another PC')
  fireEvent.change(screen.getByLabelText('Name'), {
    target: { value: 'After the boss' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Create restore point' }))
  await waitFor(() =>
    expect(create).toHaveBeenCalledWith('profile', 'After the boss'),
  )
  expect(await screen.findByText('Restore point created.')).toBeTruthy()
})

it('after a downgrade, restore points are read-only: restore and delete only', async () => {
  show({ pins: [pin], readOnly: true })
  const restore = vi.spyOn(ipc, 'pinRestore').mockResolvedValue('job')
  const remove = vi.spyOn(ipc, 'pinDelete').mockResolvedValue()
  expect(
    await screen.findByText(/no longer includes creating restore points/),
  ).toBeTruthy()
  expect(
    screen.queryByRole('button', { name: 'Create restore point' }),
  ).toBeNull()
  expect(screen.queryByRole('button', { name: 'Rename' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Restore' }))
  fireEvent.click(screen.getByRole('button', { name: 'Restore now' }))
  await waitFor(() => expect(restore).toHaveBeenCalledWith('snap'))
  fireEvent.click(await screen.findByRole('button', { name: 'Delete' }))
  const dialog = screen.getByRole('alertdialog', {
    name: 'Confirm restore point action',
  })
  fireEvent.click(dialog.querySelector('button') as HTMLButtonElement)
  await waitFor(() => expect(remove).toHaveBeenCalledWith('snap'))
})

it('renames with Plus and shows the limit message', async () => {
  show({ pins: [pin], readOnly: false })
  vi.spyOn(ipc, 'pinRename').mockRejectedValue('cloud_pin_limit')
  fireEvent.click(await screen.findByRole('button', { name: 'Rename' }))
  fireEvent.change(screen.getByLabelText('New name'), {
    target: { value: 'Renamed' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Save name' }))
  expect(await screen.findByText(/10 per game and 200 in total/)).toBeTruthy()
})

it('shows nothing without a Cloud account', async () => {
  const { container } = show('cloud_not_connected')
  await waitFor(() => expect(container.textContent).toBe(''))
})
