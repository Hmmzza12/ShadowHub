import { createMemoryHistory } from '@tanstack/react-router'
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '@/app/app'
import { appearanceIpc, fallbackAppearance } from '@/lib/appearance-ipc'
import { keyIpc } from '@/lib/key-ipc'
import { manualIpc } from '@/lib/manual-ipc'
import {
  diagnosticIpc,
  libraryIpc,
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
  vi.spyOn(libraryIpc, 'sourceStatuses').mockResolvedValue([])
  vi.spyOn(libraryIpc, 'revision').mockResolvedValue(1)
  vi.spyOn(libraryIpc, 'counts').mockResolvedValue({
    all: 0,
    recent: 0,
    favorites: 0,
    installed: 0,
    wanted: 0,
    backlog: 0,
    playing: 0,
    completed: 0,
    sources: [],
  })
  vi.spyOn(appearanceIpc, 'state').mockResolvedValue(fallbackAppearance)
  const start = vi
    .spyOn(sourceIpc, 'start')
    .mockResolvedValue(scanStatus('queued'))
  const cancel = vi.spyOn(sourceIpc, 'cancel').mockResolvedValue(true)
  const logs = vi.spyOn(diagnosticIpc, 'page').mockResolvedValue({
    entries: [],
    nextCursor: null,
    malformedEntriesSkipped: 0,
  })
  const preview = vi.spyOn(recoveryIpc, 'compareSnapshot').mockResolvedValue({
    snapshot: {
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
    },
    exportedAt: Date.UTC(2026, 11, 12, 12),
    gamesAdded: 1,
    gamesRestored: 2,
    gamesLeaving: 1,
    sessionsAdded: 1,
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

describe('Library & sources (Batch E3)', () => {
  beforeEach(() => vi.restoreAllMocks())

  const store = (
    id: string,
    type: string,
    name: string,
    availability: SourceDescriptor['availability'] = 'available',
  ): SourceDescriptor => ({
    sourceInstanceId: id,
    sourceTypeId: type,
    displayName: name,
    availability,
    availabilityMessage: null,
    libraryScan: true,
    configurationFields: [],
  })

  it('gives every store its own row with words for its state', async () => {
    configureSettings()
    vi.spyOn(sourceIpc, 'descriptors').mockResolvedValue([
      store('steam-default', 'steam', 'Steam'),
      store('ea-local', 'ea', 'EA app', 'degraded'),
      store('ubisoft-local', 'ubisoft', 'Ubisoft Connect', 'unavailable'),
      // Emulated games live under Settings › Emulators, not in the store list.
      store(
        'emulation-local',
        'emulation',
        'Emulated games',
        'requiresConfiguration',
      ),
    ])
    vi.spyOn(libraryIpc, 'sourceStatuses').mockResolvedValue([
      {
        ...scanStatus('completed'),
        lastCompletedAt: Date.now() - 2 * 3_600_000,
      },
      {
        ...scanStatus('failed'),
        runId: 'run-ea',
        sourceInstanceId: 'ea-local',
        errorMessage: 'The EA app library file could not be read.',
        lastCompletedAt: Date.now() - 2 * 86_400_000,
      },
    ])
    vi.spyOn(libraryIpc, 'counts').mockResolvedValue({
      all: 154,
      recent: 0,
      favorites: 0,
      installed: 0,
      wanted: 0,
      backlog: 0,
      playing: 0,
      completed: 0,
      sources: [
        { sourceInstanceId: 'steam-default', displayName: 'Steam', count: 142 },
        { sourceInstanceId: 'ea-local', displayName: 'EA app', count: 12 },
      ],
    })
    renderSettings()
    const stores = await screen.findByRole('region', {
      name: 'Stores on this PC',
    })
    expect(
      await within(stores).findByText(
        /Connected · 142 games · scanned 2 h ago/,
      ),
    ).toBeVisible()
    expect(
      await within(stores).findByText(
        /Couldn’t read the library · showing 12 games from the last scan, 2 days ago/,
      ),
    ).toBeVisible()
    expect(
      within(stores).getByText(
        'Not installed on this PC · install it to add its games here',
      ),
    ).toBeVisible()
    expect(within(stores).queryByText('Emulated games')).toBeNull()
    // Details says why; Retry scans that store again.
    fireEvent.click(within(stores).getByRole('button', { name: 'Details' }))
    const why = await screen.findByRole('dialog', {
      name: 'EA app: couldn’t read the library',
    })
    expect(why).toHaveTextContent('The EA app library file could not be read.')
    fireEvent.click(within(why).getByRole('button', { name: 'Retry' }))
    await waitFor(() =>
      expect(sourceIpc.start).toHaveBeenCalledWith('ea-local'),
    )
    fireEvent.click(within(stores).getByRole('button', { name: 'Rescan' }))
    await waitFor(() =>
      expect(sourceIpc.start).toHaveBeenCalledWith('steam-default'),
    )
  })

  it('stops a running scan by its run', async () => {
    const configured = configureSettings()
    vi.spyOn(libraryIpc, 'sourceStatuses').mockResolvedValue([
      scanStatus('running'),
    ])
    renderSettings()
    fireEvent.click(await screen.findByRole('button', { name: 'Stop' }))
    await waitFor(() => expect(configured.cancel).toHaveBeenCalledWith('run-1'))
  })

  it('adds a game folder with the Windows folder picker and removes one after asking', async () => {
    configureSettings()
    vi.spyOn(sourceIpc, 'descriptors').mockResolvedValue([
      store('steam-default', 'steam', 'Steam'),
      store('folder-local', 'folder', 'Game folders'),
    ])
    // The list is read again after each save, as the app does.
    let saved = ['D:\\Games']
    vi.spyOn(sourceIpc, 'paths').mockImplementation(async () => saved)
    const save = vi
      .spyOn(sourceIpc, 'savePaths')
      .mockImplementation(async (_id, paths) => {
        saved = paths
      })
    vi.spyOn(manualIpc, 'pickFolder').mockResolvedValue('E:\\Portable Ω')
    renderSettings()
    const folders = await screen.findByRole('region', { name: 'Game folders' })
    expect(await within(folders).findByText('D:\\Games')).toBeVisible()
    fireEvent.click(
      within(folders).getByRole('button', { name: 'Add a game folder' }),
    )
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith('folder-local', [
        'D:\\Games',
        'E:\\Portable Ω',
      ]),
    )
    // Saving the list scans the folders.
    await waitFor(() =>
      expect(sourceIpc.start).toHaveBeenCalledWith('folder-local'),
    )
    fireEvent.click(
      (await within(folders).findAllByRole('button', { name: 'Remove' }))[0]!,
    )
    const question = await screen.findByRole('dialog', {
      name: 'Remove D:\\Games from SHADOW HUB?',
    })
    expect(save).toHaveBeenCalledTimes(1)
    fireEvent.click(within(question).getByRole('button', { name: 'Remove' }))
    await waitFor(() =>
      expect(save).toHaveBeenLastCalledWith('folder-local', ['E:\\Portable Ω']),
    )
  })

  it('scans every store that can be read with Scan everything now', async () => {
    configureSettings()
    vi.spyOn(sourceIpc, 'descriptors').mockResolvedValue([
      store('steam-default', 'steam', 'Steam'),
      store('folder-local', 'folder', 'Game folders'),
      store('ubisoft-local', 'ubisoft', 'Ubisoft Connect', 'unavailable'),
    ])
    vi.spyOn(sourceIpc, 'paths').mockResolvedValue([])
    renderSettings()
    fireEvent.click(
      await screen.findByRole('button', { name: 'Scan everything now' }),
    )
    await waitFor(() => expect(sourceIpc.start).toHaveBeenCalledTimes(2))
    expect(sourceIpc.start).not.toHaveBeenCalledWith('ubisoft-local')
  })

  it('shows uninstalled games unless the Installed-only view is on', async () => {
    configureSettings()
    const view = vi
      .spyOn(appearanceIpc, 'setLibraryView')
      .mockImplementation(async (sort, installedOnly) => ({
        ...fallbackAppearance,
        librarySort: sort,
        libraryInstalledOnly: installedOnly,
      }))
    renderSettings()
    const toggle = await screen.findByRole('switch', {
      name: 'Show uninstalled games',
    })
    expect(toggle).toHaveAttribute('aria-checked', 'true')
    fireEvent.click(toggle)
    await waitFor(() => expect(view).toHaveBeenCalledWith('recent', true))
    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'false'))
    // Rows the app cannot do yet are not shown.
    expect(screen.queryByText('Later update')).toBeNull()
  })
})

describe('Steam Web API key (in Connected accounts)', () => {
  beforeEach(() => vi.restoreAllMocks())

  function mockKeys(ending: string | null) {
    vi.spyOn(keyIpc, 'statuses').mockResolvedValue([
      {
        providerId: 'steam',
        state: ending ? 'saved' : 'missing',
        ending,
        savedAt: ending ? 1 : null,
        checkedAt: ending ? 1 : null,
      },
    ])
  }

  async function steamCard() {
    renderSettings('connected')
    return screen.findByText('Steam', { selector: '.sh-set-row__title' })
  }

  it('reports the saved key by its ending, never in full', async () => {
    configureSettings({
      state: 'configured',
      steamId: '76561198000000000',
      message: null,
    })
    mockKeys('ab12')
    await steamCard()
    expect(await screen.findByText(/Key ending in ab12/)).toBeVisible()
    expect(screen.getByText(/SteamID 76561198000000000/)).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Change key' }))
    expect(screen.getByLabelText('SteamID')).toHaveValue('76561198000000000')
    expect(screen.getByLabelText('Steam Web API key')).toHaveValue('')
    expect(screen.queryByDisplayValue('stored-secret')).not.toBeInTheDocument()
  })

  it('submits both fields and clears the secret input after saving', async () => {
    const { save } = configureSettings()
    mockKeys(null)
    await steamCard()
    fireEvent.click(await screen.findByRole('button', { name: 'Add key' }))
    fireEvent.change(screen.getByLabelText('SteamID'), {
      target: { value: '76561198000000000' },
    })
    fireEvent.change(screen.getByLabelText('Steam Web API key'), {
      target: { value: 'new-secret' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Check and save' }))
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith('76561198000000000', 'new-secret'),
    )
    expect(
      await screen.findByText('Steam credentials saved securely.'),
    ).toBeVisible()
    expect(screen.queryByDisplayValue('new-secret')).not.toBeInTheDocument()
  })

  it('requires an explicit second action before removing credentials', async () => {
    const { remove } = configureSettings({
      state: 'configured',
      steamId: '76561198000000000',
      message: null,
    })
    mockKeys('ab12')
    await steamCard()
    fireEvent.click(await screen.findByRole('button', { name: 'Remove' }))
    expect(remove).not.toHaveBeenCalled()
    const confirm = screen.getByRole('group', { name: 'Confirm removal' })
    fireEvent.click(within(confirm).getByRole('button', { name: 'Remove' }))
    await waitFor(() => expect(remove).toHaveBeenCalledOnce())
    expect(
      await screen.findByText('SteamID and key removed from this PC.'),
    ).toBeVisible()
  })

  it('shows Credential Manager unavailability without offering to save', async () => {
    configureSettings({
      state: 'unavailable',
      steamId: null,
      message: 'Windows Credential Manager is unavailable.',
    })
    mockKeys(null)
    await steamCard()
    expect(
      await screen.findByText('Windows Credential Manager is unavailable.'),
    ).toBeVisible()
    expect(
      screen.queryByRole('button', { name: 'Add key' }),
    ).not.toBeInTheDocument()
  })

  it('offers only the accounts that work, and says why Epic is not one', async () => {
    configureSettings()
    mockKeys(null)
    await steamCard()
    expect(screen.getByText('RetroAchievements')).toBeVisible()
    for (const name of ['Epic Games', 'Xbox', 'GOG', 'Coming soon'])
      expect(screen.queryByText(name)).toBeNull()
    expect(
      screen.getByText(
        'Epic doesn’t offer a way for other apps to read your achievements. You can tick them by hand.',
      ),
    ).toBeVisible()
    expect(
      screen.getByText(
        'Connecting is optional. Hand ticks always keep working.',
      ),
    ).toBeVisible()
  })
})

describe('diagnostics and recovery', () => {
  beforeEach(() => vi.restoreAllMocks())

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

  it('shows what a restore would change without modifying data', async () => {
    const configured = configureSettings()
    renderSettings('system')
    const file = new File(['{"format":"shadow-hub-library"}'], 'library.json', {
      type: 'application/json',
    })

    await screen.findByText('Library snapshot')
    fireEvent.change(screen.getByLabelText('Library snapshot file'), {
      target: { files: [file] },
    })

    await waitFor(() =>
      expect(configured.preview).toHaveBeenCalledWith(
        '{"format":"shadow-hub-library"}',
      ),
    )
    const changes = await screen.findByRole('group', {
      name: 'What will change',
    })
    expect(changes).toHaveTextContent('Adds 1 game')
    expect(changes).toHaveTextContent(
      'restores the details, ratings and play time of 2 games',
    )
    // A game not in the snapshot is named as leaving the library: never hidden.
    expect(changes).toHaveTextContent(
      '1 game in your library isn’t in this snapshot',
    )
    expect(changes).toHaveTextContent('Nothing on this PC is deleted')
    expect(configured.restore).not.toHaveBeenCalled()
  })

  it('restores only from the preview, and Cancel changes nothing', async () => {
    const configured = configureSettings()
    renderSettings('system')
    await screen.findByText('Library snapshot')
    const choose = () =>
      fireEvent.change(screen.getByLabelText('Library snapshot file'), {
        target: { files: [new File(['{}'], 'library.json')] },
      })
    choose()
    await screen.findByRole('group', { name: 'What will change' })
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(configured.restore).not.toHaveBeenCalled()
    expect(screen.queryByRole('group', { name: 'What will change' })).toBeNull()

    choose()
    const changes = await screen.findByRole('group', {
      name: 'What will change',
    })
    fireEvent.click(within(changes).getByRole('button', { name: 'Restore' }))
    await waitFor(() =>
      expect(configured.restore).toHaveBeenCalledWith('{}', true),
    )
    expect(
      await screen.findByText(
        /Close and reopen SHADOW HUB to finish the restore/,
      ),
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
