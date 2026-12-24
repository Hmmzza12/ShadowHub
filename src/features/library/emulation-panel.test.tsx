import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { emulationIpc, type EmulationGameDetails } from '@/lib/emulation-ipc'
import type { LibrarySource } from '@/lib/ipc'
import { EmulationPanel } from './emulation-panel'

afterEach(() => vi.restoreAllMocks())

const source: LibrarySource = {
  gameSourceId: 'association-1',
  externalId: 'group-1',
  sourceInstanceId: 'emulation-local',
  sourceTypeId: 'emulation',
  sourceLabel: 'PlayStation 2 shelf',
  ownership: 'owned',
}
const details: EmulationGameDetails = {
  associationId: 'association-1',
  groupId: 'group-1',
  sourceLabel: 'PlayStation 2 shelf',
  platform: 'playstation-2',
  importedTitle: 'Fixture Game',
  userTitleOverride: null,
  defaultProfileId: 'profile-a',
  selectedProfileId: 'profile-a',
  selectedRomFileId: 'disc-1',
  files: [
    {
      id: 'disc-1',
      relativePath: 'Fixture Game (Disc 1).iso',
      discNumber: 1,
      isPlaylist: false,
      available: true,
    },
    {
      id: 'disc-2',
      relativePath: 'Fixture Game (Disc 2).iso',
      discNumber: 2,
      isPlaylist: false,
      available: false,
    },
  ],
  compatibleProfiles: [
    {
      id: 'profile-a',
      name: 'Primary emulator',
      presetKind: 'pcsx2',
      platform: 'playstation-2',
      executablePath: 'C:\\Tools\\PCSX2\\pcsx2.exe',
      argumentTemplate: '"{rom}"',
      workingDirectory: null,
      supportedExtensions: ['iso'],
      status: 'available',
      statusMessage: null,
    },
  ],
}

function show() {
  return render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <EmulationPanel sources={[source]} />
    </QueryClientProvider>,
  )
}

it('shows platform and multi-disc availability without treating selection as launch', async () => {
  vi.spyOn(emulationIpc, 'details').mockResolvedValue(details)
  const save = vi.spyOn(emulationIpc, 'prefer').mockResolvedValue()
  show()
  expect(await screen.findByText('playstation-2')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Game file' }))
  expect(screen.getByRole('option', { name: /Disc 1/ })).toBeEnabled()
  expect(screen.getByRole('option', { name: /Disc 2.*Missing/ })).toBeDisabled()
  expect(
    screen.getByText(/Saving this choice does not start the game/),
  ).toBeVisible()
  expect(save).not.toHaveBeenCalled()
})

it('persists an explicit emulator and ROM preference', async () => {
  vi.spyOn(emulationIpc, 'details').mockResolvedValue(details)
  const save = vi.spyOn(emulationIpc, 'prefer').mockResolvedValue()
  show()
  fireEvent.click(await screen.findByRole('button', { name: 'Save' }))
  await waitFor(() =>
    expect(save).toHaveBeenCalledWith('association-1', 'profile-a', 'disc-1'),
  )
  expect(await screen.findByText('Saved.')).toBeVisible()
})

it('isolates detail-loading failures from the rest of the game view', async () => {
  vi.spyOn(emulationIpc, 'details').mockRejectedValue('Missing ROM source')
  show()
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Missing ROM source',
  )
})
