import { createMemoryHistory } from '@tanstack/react-router'
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { App } from '@/app/app'
import { appearanceIpc, fallbackAppearance } from '@/lib/appearance-ipc'
import { couchIpc, defaultCouchSettings } from '@/lib/couch-ipc'
import { libraryIpc, sourceIpc, type SourceDescriptor } from '@/lib/ipc'
import { saveIpc, type SaveView } from '@/lib/save-ipc'
import { defaultUiPreferences, uiIpc } from '@/lib/ui-ipc'

const store = (
  id: string,
  name: string,
  over: Partial<SourceDescriptor> = {},
): SourceDescriptor => ({
  sourceInstanceId: id,
  sourceTypeId: id.split('-')[0]!,
  displayName: name,
  availability: 'available',
  availabilityMessage: null,
  libraryScan: true,
  configurationFields: [],
  ...over,
})
const saves: SaveView = {
  profiles: [],
  jobs: [],
  settings: { autoBackup: true, keepLatest: 10, dailyDays: 30, capBytes: null },
  totalBytes: 0,
  busy: false,
  gameTitles: {},
}

function configure(onboarding: 'pending' | 'done' = 'pending') {
  vi.spyOn(appearanceIpc, 'state').mockResolvedValue(fallbackAppearance)
  vi.spyOn(uiIpc, 'get').mockResolvedValue(defaultUiPreferences)
  vi.spyOn(uiIpc, 'onboarding').mockResolvedValue(onboarding)
  const done = vi.spyOn(uiIpc, 'setOnboarding').mockResolvedValue('done')
  vi.spyOn(couchIpc, 'state').mockResolvedValue({
    preferences: defaultCouchSettings,
    fullscreen: false,
  })
  const couch = vi
    .spyOn(couchIpc, 'save')
    .mockImplementation(async (settings) => settings)
  vi.spyOn(sourceIpc, 'descriptors').mockResolvedValue([
    store('steam-local', 'Steam'),
    store('epic-local', 'Epic Games', {
      availability: 'unavailable',
      availabilityMessage: 'No Epic manifest folder found.',
    }),
    store('gog-local', 'GOG Galaxy', { availability: 'degraded' }),
    store('folder-local', 'Game folders'),
    store('manual-local', 'Added by you'),
  ])
  vi.spyOn(sourceIpc, 'paths').mockResolvedValue([])
  vi.spyOn(saveIpc, 'view').mockResolvedValue(saves)
  return { done, couch }
}

function renderAt(path: string) {
  render(<App history={createMemoryHistory({ initialEntries: [path] })} />)
}

afterEach(() => vi.restoreAllMocks())

describe('the welcome (Batch G)', () => {
  it('opens first on a new PC, with one clear start and sign-in for existing accounts (G1)', async () => {
    configure('pending')
    renderAt('/library')
    expect(
      await screen.findByRole('heading', { name: 'Welcome to SHADOW HUB' }),
    ).toBeVisible()
    expect(screen.getByText(/No account needed\./)).toBeInTheDocument()
    fireEvent.click(
      screen.getByRole('button', { name: 'I have an account · Sign in' }),
    )
    expect(
      await screen.findByRole('dialog', { name: 'Sign in to SHADOW HUB' }),
    ).toBeVisible()
  })

  it('has no sign-in in the friends’ beta (no Cloud yet)', async () => {
    Object.assign(globalThis, { __BETA__: true })
    try {
      configure('pending')
      renderAt('/library')
      expect(
        await screen.findByRole('heading', { name: 'Welcome to SHADOW HUB' }),
      ).toBeVisible()
      expect(
        screen.queryByRole('button', { name: 'I have an account · Sign in' }),
      ).toBeNull()
    } finally {
      Object.assign(globalThis, { __BETA__: false })
    }
  })

  it('ticks the stores found on this PC and says why others are not (G2)', async () => {
    configure()
    renderAt('/welcome?step=find')
    const stores = await screen.findByRole('list', { name: 'Stores' })
    await within(stores).findByText('Steam')
    expect(
      within(stores).getByRole('checkbox', { name: /Steam/ }),
    ).toBeChecked()
    const epic = within(stores).getByRole('checkbox', { name: /Epic Games/ })
    expect(epic).toBeDisabled()
    expect(await within(stores).findByText('Not found on this PC')).toBeTruthy()
    // Folders are added with their own button; manual games are not a store.
    expect(within(stores).queryByText('Added by you')).toBeNull()
    expect(
      screen.getByRole('button', { name: '+ Add a game folder' }),
    ).toBeInTheDocument()
    // A store that scans this PC's libraries without its online key is found too.
    expect(
      within(stores).getByRole('checkbox', { name: /GOG Galaxy/ }),
    ).toBeChecked()
    expect(screen.getByRole('button', { name: 'Scan 2 stores' })).toBeVisible()
    fireEvent.click(within(stores).getByRole('checkbox', { name: /Steam/ }))
    fireEvent.click(
      within(stores).getByRole('checkbox', { name: /GOG Galaxy/ }),
    )
    expect(screen.getByRole('button', { name: 'Continue' })).toBeVisible()
  })

  it('scans each chosen store on its own line and lets you continue at once (G3)', async () => {
    configure()
    const start = vi.spyOn(sourceIpc, 'start').mockResolvedValue({
      runId: 'run-1',
      sourceInstanceId: 'steam-local',
      state: 'running',
    } as never)
    vi.spyOn(sourceIpc, 'statuses').mockResolvedValue([
      {
        runId: 'run-1',
        sourceInstanceId: 'steam-local',
        state: 'running',
        committedObservations: 3,
      } as never,
    ])
    renderAt('/welcome?step=find')
    fireEvent.click(await screen.findByRole('checkbox', { name: /GOG Galaxy/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'Scan 1 store' }))
    await waitFor(() => expect(start).toHaveBeenCalledWith('steam-local'))
    const scans = await screen.findByRole('list', { name: 'Scans' })
    expect(await within(scans).findByText('Scanning… 3 so far')).toBeVisible()
    expect(screen.getByText(/^3 found so far\./)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    expect(
      await screen.findByRole('heading', { name: 'Make it yours' }),
    ).toBeVisible()
  })

  it('asks once about a controller; Yes makes Shadow Mode the start-up choice (G4, G4b)', async () => {
    const { couch } = configure()
    renderAt('/welcome?step=yours')
    const question = await screen.findByRole('dialog', {
      name: 'Do you play with a controller?',
    })
    expect(question).toHaveTextContent(
      'No controller found yet: plug one in or press a button',
    )
    fireEvent.click(
      within(question).getByRole('button', {
        name: 'Yes, open in Shadow Mode',
      }),
    )
    await waitFor(() =>
      expect(couch).toHaveBeenCalledWith(
        expect.objectContaining({ startupFullscreen: true }),
      ),
    )
    expect(
      screen.queryByRole('dialog', { name: 'Do you play with a controller?' }),
    ).toBeNull()
    expect(screen.getByRole('radiogroup', { name: 'Theme' })).toBeVisible()
    expect(
      screen.getByRole('switch', { name: 'Back up saves after playing' }),
    ).toBeInTheDocument()
  })

  describe('the one question about motion (D70)', () => {
    const open = async () => {
      renderAt('/welcome?step=yours')
      await screen.findByRole('dialog', {
        name: 'Do you play with a controller?',
      })
      fireEvent.keyDown(window, { key: 'Escape' })
      await waitFor(() =>
        expect(
          screen.queryByRole('dialog', {
            name: 'Do you play with a controller?',
          }),
        ).toBeNull(),
      )
    }
    const motionSpies = () => {
      const saveUi = vi
        .spyOn(uiIpc, 'save')
        .mockImplementation(async (next) => next)
      const update = vi
        .spyOn(appearanceIpc, 'update')
        .mockImplementation(async (change) => ({
          ...fallbackAppearance,
          reduceMotion: change.reduceMotion,
        }))
      return { saveUi, update }
    }

    afterEach(() => window.localStorage.clear())

    it('is asked when Windows animations are off; "Keep on" saves Reduce motion: Off and the question does not come back', async () => {
      configure()
      const { saveUi, update } = motionSpies()
      await open()
      expect(
        screen.getByText(
          'Windows animations are off. Keep SHADOW HUB’s animations on?',
        ),
      ).toBeVisible()
      fireEvent.click(screen.getByRole('button', { name: 'Keep on' }))
      await waitFor(() =>
        expect(saveUi).toHaveBeenLastCalledWith(
          expect.objectContaining({ motionIgnoreSystem: true }),
          expect.anything(),
        ),
      )
      // Reduce motion was not On, so the synced setting is left alone.
      expect(update).not.toHaveBeenCalled()
      expect(window.localStorage.getItem('sh-welcome-motion')).toBe('keep')
      expect(screen.getByText(/Kept on\./)).toBeVisible()
      expect(screen.queryByRole('button', { name: 'Keep on' })).toBeNull()
    })

    it('"Reduce" saves Reduce motion: On, and the question stays answered when the page is opened again', async () => {
      configure()
      const { saveUi, update } = motionSpies()
      await open()
      fireEvent.click(screen.getByRole('button', { name: 'Reduce' }))
      await waitFor(() =>
        expect(update).toHaveBeenCalledWith(
          expect.objectContaining({ reduceMotion: true }),
        ),
      )
      expect(saveUi).toHaveBeenLastCalledWith(
        expect.objectContaining({ motionIgnoreSystem: false }),
        expect.anything(),
      )
      expect(window.localStorage.getItem('sh-welcome-motion')).toBe('reduce')
      cleanup()
      vi.restoreAllMocks()
      configure()
      motionSpies()
      await open()
      // Back in the step: no question, only the answer.
      expect(screen.queryByRole('button', { name: 'Reduce' })).toBeNull()
      expect(screen.getByText(/Reduced\./)).toBeVisible()
    })

    it('is not asked at all when Windows animations are on', async () => {
      vi.stubGlobal('matchMedia', (query: string) => ({
        matches: false,
        media: query,
        addEventListener() {},
        removeEventListener() {},
      }))
      configure()
      motionSpies()
      await open()
      expect(screen.getByRole('radiogroup', { name: 'Theme' })).toBeVisible()
      expect(screen.queryByText(/Windows animations are off/)).toBeNull()
      expect(screen.queryByRole('button', { name: 'Keep on' })).toBeNull()
    })
  })

  it('Esc is Not now and keeps the desktop (G4b)', async () => {
    const { couch } = configure()
    renderAt('/welcome?step=yours')
    await screen.findByRole('dialog', {
      name: 'Do you play with a controller?',
    })
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', {
          name: 'Do you play with a controller?',
        }),
      ).toBeNull(),
    )
    expect(couch).not.toHaveBeenCalled()
  })

  it('ends with the library count, one optional Cloud card, and is not shown again (G5)', async () => {
    const { done } = configure()
    vi.spyOn(libraryIpc, 'counts').mockResolvedValue({
      all: 5,
      sources: [
        { sourceInstanceId: 'steam-local', displayName: 'Steam', count: 5 },
      ],
    } as never)
    renderAt('/welcome?step=ready')
    expect(
      await screen.findByText('5 games from 1 store. Covers fill in shortly.'),
    ).toBeInTheDocument()
    expect(screen.getByText('Play on more than one PC?')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Open my library' }))
    await waitFor(() => expect(done).toHaveBeenCalledWith('done'))
  })
})
