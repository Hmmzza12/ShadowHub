import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { SaveManagement } from './save-management'
import { AppearanceContext } from '@/features/appearance/appearance-context'
import { fallbackAppearance } from '@/lib/appearance-ipc'
import { saveIpc as ipc, type SaveView } from '@/lib/save-ipc'
const fixture: SaveView = {
  profiles: [
    {
      profile: {
        id: 'profile',
        gameId: 'game',
        gameSourceId: null,
        name: 'Character A',
        active: true,
        autoBackup: true,
        createdAt: 1,
      },
      roots: [
        {
          id: 'root',
          profileId: 'profile',
          path: 'E:\\Synthetic saves',
          kind: 'directory',
          origin: 'user',
          confidence: 'user',
          filtersJson: '{}',
        },
      ],
      history: [
        {
          id: 'snapshot',
          profileId: 'profile',
          createdAt: 123456,
          reason: 'manual',
          parentId: null,
          totalBytes: 42,
          changedFiles: 1,
          pinned: false,
          state: 'available',
          contentHash: 'hash',
        },
      ],
      bytes: 42,
    },
  ],
  jobs: [],
  settings: { autoBackup: true, keepLatest: 10, dailyDays: 30, capBytes: null },
  totalBytes: 42,
  busy: false,
  gameTitles: { game: 'Synthetic Game' },
}
afterEach(() => vi.restoreAllMocks())
function show(data = fixture) {
  vi.spyOn(ipc, 'view').mockResolvedValue(data)
  return render(
    <QueryClientProvider
      client={
        new QueryClient({
          defaultOptions: {
            queries: { retry: false },
            mutations: { retry: false },
          },
        })
      }
    >
      <SaveManagement gameId="game" gameTitle="Synthetic Game" />
    </QueryClientProvider>,
  )
}
it('requires explicit closed-game confirmation before restore', async () => {
  const restore = vi.spyOn(ipc, 'restore').mockResolvedValue('job')
  show()
  fireEvent.click(
    await screen.findByRole('button', { name: 'Restore version' }),
  )
  expect(restore).not.toHaveBeenCalled()
  const confirm = screen.getByRole('button', { name: 'Confirm restore' })
  expect(confirm).toBeDisabled()
  fireEvent.click(screen.getByLabelText(/The game is closed/))
  fireEvent.click(confirm)
  await waitFor(() => expect(restore).toHaveBeenCalledWith('snapshot'))
  expect(await screen.findByText(/Restore completed/)).toBeInTheDocument()
})
it('cancel never dispatches and unchanged backups are explained', async () => {
  const backup = vi.spyOn(ipc, 'backup').mockResolvedValue({
    snapshotId: null,
    changedFiles: 0,
    message: 'Save content is unchanged; no redundant snapshot created.',
  })
  show()
  fireEvent.click(await screen.findByRole('button', { name: 'Backup Now' }))
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(backup).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Backup Now' }))
  fireEvent.click(screen.getByLabelText(/The game is closed/))
  fireEvent.click(screen.getByRole('button', { name: 'Confirm backup' }))
  expect(await screen.findByText(/no redundant snapshot/)).toBeInTheDocument()
})
it('requires scope consent for manual paths and retains user input on error', async () => {
  vi.spyOn(ipc, 'create').mockRejectedValue('save_protected_root')
  show({ ...fixture, profiles: [] })
  fireEvent.change(
    screen.getByLabelText('Exact save paths, one file or directory per line'),
    { target: { value: 'E:\\Synthetic saves' } },
  )
  expect(screen.getByRole('button', { name: 'Add profile' })).toBeDisabled()
  fireEvent.click(screen.getByLabelText(/I reviewed these exact paths/))
  fireEvent.click(screen.getByRole('button', { name: 'Add profile' }))
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Choose the game’s own save folder inside it.',
  )
  expect(
    screen.getByLabelText('Exact save paths, one file or directory per line'),
  ).toHaveValue('E:\\Synthetic saves')
})
it('restored inactive profiles cannot back up; files load only on request', async () => {
  const data = structuredClone(fixture)
  data.profiles[0]!.profile.active = false
  const manifest = vi.spyOn(ipc, 'manifest').mockResolvedValue({
    version: 1,
    id: 'snapshot',
    gameId: 'game',
    profileId: 'profile',
    contentHash: 'hash',
    files: [{ rootId: 'root', path: 'slot 1.sav', size: 42, hash: 'hash' }],
  })
  show(data)
  expect(
    await screen.findByRole('button', { name: 'Backup Now' }),
  ).toBeDisabled()
  expect(manifest).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Inspect files' }))
  expect(await screen.findByText(/slot 1.sav/)).toBeInTheDocument()
})
it('corruption is isolated with actionable recovery guidance', async () => {
  vi.spyOn(ipc, 'verify').mockRejectedValue('save_content_corrupt')
  show()
  fireEvent.click(
    await screen.findByRole('button', { name: 'Verify integrity' }),
  )
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Try an earlier one',
  )
})

it('shows the version history open in Studio (ST7) and closed in the other themes', async () => {
  vi.spyOn(ipc, 'view').mockResolvedValue(fixture)
  const themed = (theme: string) => (
    <AppearanceContext.Provider
      value={{
        appearance: { ...fallbackAppearance, resolvedThemeId: theme },
        isPending: false,
        isError: false,
        replace: () => {},
      }}
    >
      <QueryClientProvider client={new QueryClient()}>
        <SaveManagement gameId="game" gameTitle="Synthetic Game" />
      </QueryClientProvider>
    </AppearanceContext.Provider>
  )
  const studio = render(themed('studio'))
  await screen.findByText('Version history')
  expect(document.querySelector('details.save-history')).toHaveAttribute('open')
  studio.unmount()
  render(themed('obsidian'))
  await screen.findByText('Version history')
  expect(document.querySelector('details.save-history')).not.toHaveAttribute(
    'open',
  )
})
