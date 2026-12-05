import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { emulationIpc } from '@/lib/emulation-ipc'
import { sourceIpc } from '@/lib/ipc'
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

function mocks() {
  vi.spyOn(emulationIpc, 'presets').mockResolvedValue([
    {
      id: 'dolphin',
      name: 'Dolphin',
      platform: 'gamecube',
      argumentTemplate: '-e "{rom}"',
      supportedExtensions: ['iso', 'rvz'],
      documentationUrl: 'https://example.test',
      note: 'Review the installed version.',
    },
  ])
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
  vi.spyOn(sourceIpc, 'statuses').mockResolvedValue([])
}

it('shows unavailable emulators and keeps scan disabled without a ROM source', async () => {
  mocks()
  show()
  expect(await screen.findByText('Dolphin')).toBeVisible()
  expect(screen.getByText(/executable does not exist/)).toBeVisible()
  expect(
    screen.getByRole('button', { name: 'Scan ROM directories' }),
  ).toBeDisabled()
})

it('creates a profile from a preset without executing it', async () => {
  mocks()
  const save = vi.spyOn(emulationIpc, 'saveProfile').mockResolvedValue({
    id: 'profile-2',
    name: 'Dolphin',
    presetKind: 'dolphin',
    platform: 'gamecube',
    executablePath: 'C:\\Tools\\Dolphin.exe',
    argumentTemplate: '-e "{rom}"',
    workingDirectory: null,
    supportedExtensions: ['iso', 'rvz'],
    status: 'available',
    statusMessage: null,
  })
  show()
  fireEvent.click(
    await screen.findByRole('button', { name: 'Add emulator profile' }),
  )
  fireEvent.change(screen.getByLabelText('Starting preset'), {
    target: { value: 'dolphin' },
  })
  fireEvent.change(screen.getByLabelText('Emulator executable'), {
    target: { value: 'C:\\Tools\\Dolphin.exe' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Save profile' }))
  await waitFor(() =>
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({
        presetKind: 'dolphin',
        platform: 'gamecube',
        executablePath: 'C:\\Tools\\Dolphin.exe',
      }),
    ),
  )
})

it('lists which emulator plays each system, from the ROM folders set up (H3)', async () => {
  mocks()
  vi.spyOn(emulationIpc, 'sources').mockResolvedValue([
    {
      id: 'rom-1',
      label: 'Wii games',
      directoryPath: 'D:/ROMs/Wii',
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
  const heading = await screen.findByText(/Systems · which emulator plays what/)
  const list = heading.nextElementSibling as HTMLElement
  expect(list).toHaveTextContent('gamecube')
  expect(list).toHaveTextContent('Dolphin')
})
