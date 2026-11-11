import { createMemoryHistory } from '@tanstack/react-router'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '@/app/app'
import {
  diagnosticIpc,
  recoveryIpc,
  sourceIpc,
  steamSettingsIpc,
  type SourceDescriptor,
  type SourceScanStatus,
  type SteamSettingsStatus,
} from '@/lib/ipc'

const unconfigured: SteamSettingsStatus = {
  state: 'unconfigured',
  steamId: null,
  message: null,
}

function configureSettings(status: SteamSettingsStatus = unconfigured) {
  vi.spyOn(steamSettingsIpc, 'status').mockResolvedValue(status)
  const save = vi
    .spyOn(steamSettingsIpc, 'save')
    .mockImplementation(async (steamId) => ({
      state: 'configured',
      steamId,
      message: null,
    }))
  const remove = vi
    .spyOn(steamSettingsIpc, 'remove')
    .mockResolvedValue(unconfigured)
  const descriptor: SourceDescriptor = {
    sourceInstanceId: 'steam-default',
    sourceTypeId: 'steam',
    displayName: 'Steam',
    availability: 'degraded',
    availabilityMessage: 'Local Steam libraries are available.',
    libraryScan: true,
    configurationFields: [],
  }
  vi.spyOn(sourceIpc, 'descriptors').mockResolvedValue([descriptor])
  vi.spyOn(sourceIpc, 'statuses').mockResolvedValue([])
  const start = vi
    .spyOn(sourceIpc, 'start')
    .mockResolvedValue(scanStatus('queued'))
  const cancel = vi.spyOn(sourceIpc, 'cancel').mockResolvedValue(true)
  const logs = vi.spyOn(diagnosticIpc, 'page').mockResolvedValue({
    entries: [],
    nextCursor: null,
    malformedEntriesSkipped: 0,
  })
  const preview = vi.spyOn(recoveryIpc, 'previewSnapshot').mockResolvedValue({
    formatVersion: 1,
    datasetId: 'dataset-1',
    schemaVersion: 2,
    libraryRevision: 4,
    sources: 1,
    games: 3,
    gameSources: 3,
    installations: 2,
    fieldProvenance: 3,
    playSessions: 1,
  })
  const restore = vi.spyOn(recoveryIpc, 'restoreSnapshot').mockResolvedValue({
    restartRequired: true,
    recoveryBackupCreated: true,
    adjustedInstallations: 2,
  })
  vi.spyOn(recoveryIpc, 'exportSnapshot').mockResolvedValue('{}')
  return { save, remove, start, cancel, logs, preview, restore }
}

function renderSettings(page = 'library') {
  return render(
    <App
      history={createMemoryHistory({
        initialEntries: [`/settings?page=${page}`],
      })}
    />,
  )
}

describe('Steam settings', () => {
  beforeEach(() => vi.restoreAllMocks())

  it('renders descriptor-driven scan directories and keeps failures isolated', async () => {
    configureSettings()
    vi.spyOn(sourceIpc, 'descriptors').mockResolvedValue([
      {
        sourceInstanceId: 'folder-local',
        sourceTypeId: 'folder',
        displayName: 'Game folders',
        availability: 'requiresConfiguration',
        availabilityMessage: null,
        libraryScan: true,
        configurationFields: [
          {
            key: 'scanPaths',
            label: 'Game directories',
            kind: 'text',
            required: true,
          },
        ],
      },
      {
        sourceInstanceId: 'broken-local',
        sourceTypeId: 'broken',
        displayName: 'Unavailable store',
        availability: 'unavailable',
        availabilityMessage: 'Unsupported local format.',
        libraryScan: true,
        configurationFields: [],
      },
    ])
    vi.spyOn(sourceIpc, 'paths').mockResolvedValue([])
    const save = vi.spyOn(sourceIpc, 'savePaths').mockResolvedValue(undefined)
    renderSettings()
    const input = await screen.findByLabelText('Game directories')
    await waitFor(() => expect(input).toBeEnabled())
    fireEvent.change(input, { target: { value: 'C:\\Games Ω' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save directories' }))
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith('folder-local', ['C:\\Games Ω']),
    )
    expect(screen.getByText('Unavailable store')).toBeVisible()
    expect(await screen.findByText('Source directories saved.')).toBeVisible()
  })

  it('reports configured state without displaying the stored secret', async () => {
    configureSettings({
      state: 'configured',
      steamId: '76561198000000000',
      message: null,
    })
    renderSettings()

    expect(await screen.findByText('Configured')).toBeVisible()
    expect(screen.getByLabelText('SteamID')).toHaveValue('76561198000000000')
    expect(screen.getByLabelText('Steam Web API key')).toHaveValue('')
    expect(screen.queryByDisplayValue('stored-secret')).not.toBeInTheDocument()
  })

  it('submits both fields and clears the secret input after saving', async () => {
    const { save } = configureSettings()
    renderSettings()
    await screen.findByText('Not configured')

    fireEvent.change(screen.getByLabelText('SteamID'), {
      target: { value: '76561198000000000' },
    })
    fireEvent.change(screen.getByLabelText('Steam Web API key'), {
      target: { value: 'new-secret' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() =>
      expect(save).toHaveBeenCalledWith('76561198000000000', 'new-secret'),
    )
    expect(
      await screen.findByText('Steam credentials saved securely.'),
    ).toBeVisible()
    expect(screen.getByLabelText('Steam Web API key')).toHaveValue('')
  })

  it('requires an explicit second action before removing credentials', async () => {
    const { remove } = configureSettings({
      state: 'configured',
      steamId: '76561198000000000',
      message: null,
    })
    renderSettings()
    fireEvent.click(
      await screen.findByRole('button', { name: 'Remove credentials' }),
    )
    expect(remove).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Confirm removal' }))
    await waitFor(() => expect(remove).toHaveBeenCalledOnce())
    expect(await screen.findByText('Not configured')).toBeVisible()
  })

  it('shows Credential Manager unavailability without enabling save', async () => {
    configureSettings({
      state: 'unavailable',
      steamId: null,
      message: 'Windows Credential Manager is unavailable.',
    })
    renderSettings()

    expect(
      await screen.findByText('Windows Credential Manager is unavailable.'),
    ).toBeVisible()
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
  })

  it('starts a manual source refresh and shows committed progress', async () => {
    const { start } = configureSettings()
    renderSettings()
    fireEvent.click(await screen.findByRole('button', { name: 'Refresh now' }))
    await waitFor(() => expect(start).toHaveBeenCalledWith('steam-default'))
    expect(await screen.findByText(/Queued · 0 committed/)).toBeVisible()
    expect(screen.getByRole('button', { name: 'Cancel refresh' })).toBeEnabled()
  })

  it('cancels an active refresh by durable run ID', async () => {
    const configured = configureSettings()
    vi.mocked(sourceIpc.statuses).mockResolvedValue([scanStatus('running')])
    renderSettings()
    fireEvent.click(
      await screen.findByRole('button', { name: 'Cancel refresh' }),
    )
    await waitFor(() => expect(configured.cancel).toHaveBeenCalledWith('run-1'))
  })

  it('renders sanitized diagnostic source and run context', async () => {
    const configured = configureSettings()
    configured.logs.mockResolvedValue({
      entries: [
        {
          timestamp: '2026-01-01T00:00:00Z',
          level: 'WARN',
          event: 'scan_partial',
          message: 'The source completed with incomplete coverage.',
          sourceInstanceId: 'steam-default',
          runId: 'run-safe',
        },
      ],
      nextCursor: null,
      malformedEntriesSkipped: 0,
    })
    renderSettings('privacy')
    expect(
      await screen.findByText('The source completed with incomplete coverage.'),
    ).toBeVisible()
    expect(
      screen.getByText('Source: steam-default · Run: run-safe'),
    ).toBeVisible()
  })

  it('renders an empty diagnostic state', async () => {
    configureSettings()
    renderSettings('privacy')
    expect(
      await screen.findByText('No diagnostic entries are available.'),
    ).toBeVisible()
  })

  it('shows a diagnostic read error without exposing backend details', async () => {
    const configured = configureSettings()
    configured.logs.mockRejectedValue(new Error('private path detail'))
    renderSettings('privacy')
    expect(
      await screen.findByText('Diagnostic logs could not be read.'),
    ).toBeVisible()
    expect(screen.queryByText('private path detail')).not.toBeInTheDocument()
  })

  it('validates a restore file without modifying data', async () => {
    const configured = configureSettings()
    renderSettings('system')
    const file = new File(['{"format":"shadow-hub-library"}'], 'library.json', {
      type: 'application/json',
    })

    await screen.findByText('Library snapshot')
    fireEvent.change(screen.getByLabelText('Choose restore file'), {
      target: { files: [file] },
    })

    await waitFor(() =>
      expect(configured.preview).toHaveBeenCalledWith(
        '{"format":"shadow-hub-library"}',
      ),
    )
    expect(await screen.findByText(/Valid v1 snapshot/)).toBeVisible()
    expect(configured.restore).not.toHaveBeenCalled()
  })

  it('requires a second confirmation action and supports cancellation', async () => {
    const configured = configureSettings()
    renderSettings('system')
    await screen.findByText('Library snapshot')
    fireEvent.change(screen.getByLabelText('Choose restore file'), {
      target: { files: [new File(['{}'], 'library.json')] },
    })
    fireEvent.click(
      await screen.findByRole('button', { name: 'Review restore' }),
    )
    expect(configured.restore).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(configured.restore).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Review restore' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm restore' }))
    await waitFor(() =>
      expect(configured.restore).toHaveBeenCalledWith('{}', true),
    )
    expect(
      await screen.findByText(/Restore verified and backed up/),
    ).toBeVisible()
  })
})

function scanStatus(state: SourceScanStatus['state']): SourceScanStatus {
  return {
    runId: 'run-1',
    sourceInstanceId: 'steam-default',
    state,
    completeness: 'unavailable',
    committedObservations: 0,
    committedBatches: 0,
    cancellationRequested: false,
    errorCode: null,
    errorMessage: null,
  }
}
