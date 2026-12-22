import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import {
  emulationIpc,
  type EmulatorProfile,
  type EmulatorProfileInput,
} from '@/lib/emulation-ipc'
import { libraryIpc, sourceIpc } from '@/lib/ipc'
import { manualIpc } from '@/lib/manual-ipc'
import { EmulationSettings } from './emulation-settings'

afterEach(() => vi.restoreAllMocks())

function show() {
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
      <EmulationSettings />
    </QueryClientProvider>,
  )
}

const dolphin = {
  id: 'dolphin',
  name: 'Dolphin',
  platform: 'gamecube',
  argumentTemplate: '-e "{rom}"',
  supportedExtensions: ['iso', 'rvz'],
  documentationUrl: 'https://example.test',
  note: 'Review the installed version.',
}
const pcsx2 = {
  id: 'pcsx2',
  name: 'PCSX2',
  platform: 'playstation-2',
  argumentTemplate: '"{rom}"',
  supportedExtensions: ['iso', 'chd'],
  documentationUrl: 'https://example.test',
  note: '',
}

function mocks() {
  vi.spyOn(emulationIpc, 'presets').mockResolvedValue([dolphin, pcsx2])
  vi.spyOn(emulationIpc, 'profiles').mockResolvedValue([
    {
      id: 'profile-1',
      name: 'Dolphin',
      presetKind: 'dolphin',
      platform: 'gamecube',
      executablePath: 'C:\\Missing\\Dolphin.exe',
      argumentTemplate: '-e "{rom}"',
      workingDirectory: null,
      supportedExtensions: ['iso', 'rvz'],
      status: 'unavailable',
      statusMessage: 'The emulator executable does not exist.',
    },
  ])
  vi.spyOn(emulationIpc, 'sources').mockResolvedValue([])
  vi.spyOn(emulationIpc, 'detect').mockResolvedValue([
    {
      presetId: 'pcsx2',
      executablePath: 'E:\\Programs\\PCSX2\\pcsx2-qt.exe',
      cores: [],
    },
  ])
  vi.spyOn(emulationIpc, 'countGames').mockResolvedValue(3)
  vi.spyOn(sourceIpc, 'statuses').mockResolvedValue([])
  vi.spyOn(libraryIpc, 'counts').mockRejectedValue('not needed')
  vi.spyOn(libraryIpc, 'revision').mockResolvedValue(1)
}

const saved = (input: EmulatorProfileInput): EmulatorProfile => ({
  ...input,
  id: 'profile-new',
  status: 'available',
  statusMessage: null,
})

it('shows unavailable emulators and keeps scan disabled without a ROM folder', async () => {
  mocks()
  show()
  expect(await screen.findByText('Dolphin')).toBeVisible()
  expect(screen.getByText(/executable does not exist/)).toBeVisible()
  expect(screen.getByRole('button', { name: 'Scan now' })).toBeDisabled()
  expect(
    screen.getByText(
      'Use games you own. SHADOW HUB never downloads emulators, BIOS files or games.',
    ),
  ).toBeVisible()
})

it('adds a found emulator as a profile without running it', async () => {
  mocks()
  const save = vi
    .spyOn(emulationIpc, 'saveProfile')
    .mockImplementation(async (input) => saved(input))
  show()
  expect(await screen.findByText('PCSX2')).toBeVisible()
  expect(screen.getByText('Found')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Add' }))
  await waitFor(() =>
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({
        presetKind: 'pcsx2',
        platform: 'playstation-2',
        executablePath: 'E:\\Programs\\PCSX2\\pcsx2-qt.exe',
        argumentTemplate: '"{rom}"',
      }),
    ),
  )
})

it('adds a ROM folder with a found emulator and shows the dry-run count', async () => {
  mocks()
  vi.spyOn(manualIpc, 'pickFolder').mockResolvedValue('E:\\Shelf\\PS2 discs')
  const saveProfile = vi
    .spyOn(emulationIpc, 'saveProfile')
    .mockImplementation(async (input) => saved(input))
  const saveSource = vi
    .spyOn(emulationIpc, 'saveSource')
    .mockImplementation(async (input) => ({
      ...input,
      id: 'rom-new',
      status: 'available',
      statusMessage: null,
    }))
  show()
  fireEvent.click(
    await screen.findByRole('button', { name: 'Add a ROM folder…' }),
  )
  fireEvent.click(screen.getByRole('button', { name: 'Browse…' }))
  expect(await screen.findByText('E:\\Shelf\\PS2 discs')).toBeVisible()
  expect(screen.getByRole('button', { name: 'System' })).toHaveTextContent(
    'PlayStation 2',
  )
  expect(await screen.findByText('Found 3 games in this folder')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Add folder' }))
  await waitFor(() =>
    expect(saveSource).toHaveBeenCalledWith(
      expect.objectContaining({
        directoryPath: 'E:\\Shelf\\PS2 discs',
        platform: 'playstation-2',
        emulatorProfileId: 'profile-new',
      }),
    ),
  )
  expect(saveProfile).toHaveBeenCalledWith(
    expect.objectContaining({ presetKind: 'pcsx2', platform: 'playstation-2' }),
  )
})

it('lists each ROM folder with its system and the emulator that plays it (H3)', async () => {
  mocks()
  vi.spyOn(emulationIpc, 'sources').mockResolvedValue([
    {
      id: 'rom-1',
      label: 'GameCube',
      directoryPath: 'D:\\ROMs\\GameCube',
      platform: 'gamecube',
      emulatorProfileId: 'profile-1',
      supportedExtensions: ['iso'],
      recursive: true,
      enabled: true,
      status: 'available',
      statusMessage: null,
    },
  ])
  show()
  expect(await screen.findByText('GameCube')).toBeVisible()
  expect(await screen.findByText(/plays with Dolphin · 3 games/)).toBeVisible()
})
