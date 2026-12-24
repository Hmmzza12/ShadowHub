import { createMemoryHistory } from '@tanstack/react-router'
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '@/app/app'
import {
  appearanceIpc,
  fallbackAppearance,
  type AppearanceState,
} from '@/lib/appearance-ipc'
import { authIpc } from '@/lib/auth-ipc'
import { cloudIpc } from '@/lib/cloud-ipc'
import { collectionsIpc } from '@/lib/collections-ipc'
import {
  extrasIpc,
  libraryIpc,
  playIpc,
  sourceIpc,
  type LaunchStatus,
  type LibraryCounts,
  type LibraryItem,
  type LibraryPage,
  type SourceScanStatus,
} from '@/lib/ipc'
import { artMatchIpc } from '@/lib/art-match-ipc'
import { manualIpc } from '@/lib/manual-ipc'
import { metadataIpc } from '@/lib/metadata-ipc'
import { windowIpc } from '@/lib/window-ipc'
import { toasts } from '@/features/feedback/toast-queue'
import { librarySelection } from './selection'

function game(
  id: string,
  title: string,
  extra: Partial<LibraryItem> = {},
  installed = true,
): LibraryItem {
  return {
    id,
    title,
    saveStatus: 'backed_up',
    sources: [
      {
        gameSourceId: `${id}-source`,
        externalId: id,
        sourceInstanceId: 'steam-main',
        sourceTypeId: 'steam',
        sourceLabel: 'Steam',
        ownership: 'owned',
      },
    ],
    installations: [
      {
        gameSourceId: `${id}-source`,
        locationKey: 'default',
        state: installed ? 'installed' : 'notInstalled',
      },
    ],
    ...extra,
  }
}

const counts: LibraryCounts = {
  all: 248,
  recent: 15,
  favorites: 29,
  installed: 96,
  wanted: 0,
  backlog: 0,
  playing: 0,
  completed: 0,
  sources: [
    { sourceInstanceId: 'steam-main', displayName: 'Steam', count: 142 },
  ],
}

function status(
  sourceInstanceId: string,
  state: SourceScanStatus['state'],
  committedObservations = 0,
): SourceScanStatus {
  return {
    runId: `run-${sourceInstanceId}`,
    sourceInstanceId,
    state,
    completeness: 'complete',
    committedObservations,
    committedBatches: 0,
    cancellationRequested: false,
    errorCode: null,
    errorMessage: null,
  }
}

let appearance: AppearanceState

function configure(
  options: {
    page?: (search: string, installedOnly: boolean) => Partial<LibraryPage>
    statuses?: SourceScanStatus[]
    launches?: LaunchStatus[]
    appearance?: Partial<AppearanceState>
  } = {},
) {
  appearance = { ...fallbackAppearance, ...options.appearance }
  vi.spyOn(appearanceIpc, 'state').mockImplementation(async () => appearance)
  vi.spyOn(appearanceIpc, 'setLibraryView').mockImplementation(
    async (librarySort, libraryInstalledOnly) => {
      appearance = { ...appearance, librarySort, libraryInstalledOnly }
      return appearance
    },
  )
  vi.spyOn(appearanceIpc, 'update').mockImplementation(async (update) => {
    appearance = { ...appearance, libraryLayout: update.libraryLayout }
    return appearance
  })
  vi.spyOn(appearanceIpc, 'setDetailPaneOpen').mockImplementation(
    async (open) => ({ ...appearance, detailPaneOpen: open }),
  )
  vi.spyOn(libraryIpc, 'page').mockImplementation(
    async (_offset, _limit, _filter, search = '', view) => {
      const page = options.page?.(search, view?.installedOnly ?? false) ?? {}
      const items = page.items ?? []
      return {
        revision: 1,
        total: items.length,
        unfilteredTotal: items.length,
        installedTotal: items.length,
        items,
        ...page,
      }
    },
  )
  vi.spyOn(libraryIpc, 'revision').mockResolvedValue(1)
  vi.spyOn(libraryIpc, 'counts').mockResolvedValue(counts)
  vi.spyOn(libraryIpc, 'sourceStatuses').mockResolvedValue(
    options.statuses ?? [],
  )
  vi.spyOn(sourceIpc, 'descriptors').mockResolvedValue([
    {
      sourceInstanceId: 'steam-main',
      sourceTypeId: 'steam',
      displayName: 'Steam',
      availability: 'available',
      availabilityMessage: null,
      libraryScan: true,
      configurationFields: [],
    },
    {
      sourceInstanceId: 'gog-main',
      sourceTypeId: 'gog',
      displayName: 'GOG',
      availability: 'unavailable',
      availabilityMessage: null,
      libraryScan: true,
      configurationFields: [],
    },
  ])
  vi.spyOn(sourceIpc, 'start').mockResolvedValue(status('steam-main', 'queued'))
  vi.spyOn(collectionsIpc, 'list').mockResolvedValue([])
  vi.spyOn(authIpc, 'state').mockResolvedValue({
    status: 'signed_out',
    error: null,
    email: null,
    methods: [],
    factors: [],
    recovery: false,
  })
  vi.spyOn(cloudIpc, 'view').mockResolvedValue({
    account: null,
    bindings: [],
    busy: false,
    productionReady: false,
    localHeads: {},
  })
  vi.spyOn(playIpc, 'statuses').mockResolvedValue(options.launches ?? [])
  vi.spyOn(playIpc, 'choices').mockResolvedValue([
    {
      associationId: 'g-1-source',
      label: 'Steam',
      preferred: true,
      available: true,
      message: '',
    },
  ] as never)
  vi.spyOn(playIpc, 'launch').mockResolvedValue({} as never)
  vi.spyOn(extrasIpc, 'get').mockResolvedValue({
    steam: true,
    reviews: null,
    news: [],
  })
  vi.spyOn(metadataIpc, 'details').mockResolvedValue({
    gameId: 'g-1',
    title: 'Ashen Gate',
  } as never)
  vi.spyOn(windowIpc, 'isMaximized').mockResolvedValue(false)
}

async function renderLibrary(path = '/library') {
  const view = render(
    <App history={createMemoryHistory({ initialEntries: [path] })} />,
  )
  await screen.findByRole('navigation', { name: 'Library' })
  return view
}

const launch = (
  gameId: string,
  state: string,
  extra: Partial<LaunchStatus> = {},
): LaunchStatus => ({
  id: `launch-${gameId}`,
  gameId,
  associationId: `${gameId}-source`,
  state,
  message: '',
  candidates: [],
  sessionId: null,
  ...extra,
})

beforeEach(() => librarySelection.reset())
afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('library toolbar', () => {
  it('remembers the sort and the Installed toggle, and switches grid and list', async () => {
    configure({
      page: (_search, installedOnly) =>
        installedOnly
          ? {
              items: [game('g-1', 'Ashen Gate')],
              total: 1,
              unfilteredTotal: 248,
              installedTotal: 96,
            }
          : {
              items: [game('g-1', 'Ashen Gate')],
              total: 248,
              unfilteredTotal: 248,
              installedTotal: 96,
            },
    })
    await renderLibrary()
    expect(
      await screen.findByRole('heading', { level: 1, name: 'All games' }),
    ).toBeVisible()
    expect(await screen.findByText('248 games · 96 installed')).toBeVisible()

    const sort = screen.getByRole('button', { name: 'Sort' })
    expect(sort).toHaveTextContent('Recently played')
    fireEvent.click(sort)
    fireEvent.click(screen.getByRole('option', { name: 'Most played' }))
    await waitFor(() =>
      expect(appearanceIpc.setLibraryView).toHaveBeenCalledWith(
        'playtime',
        false,
      ),
    )

    const installed = screen.getByRole('button', { name: 'Installed' })
    expect(installed).toHaveAttribute('aria-pressed', 'false')
    fireEvent.click(installed)
    await waitFor(() =>
      expect(appearanceIpc.setLibraryView).toHaveBeenLastCalledWith(
        'playtime',
        true,
      ),
    )
    expect(await screen.findByText('96 installed of 248')).toBeVisible()
    expect(libraryIpc.page).toHaveBeenLastCalledWith(0, 100, 'all', '', {
      sort: 'playtime',
      installedOnly: true,
    })

    fireEvent.click(screen.getByRole('button', { name: 'List view' }))
    await waitFor(() =>
      expect(appearanceIpc.update).toHaveBeenCalledWith(
        expect.objectContaining({ libraryLayout: 'detailed_list' }),
      ),
    )
    expect(screen.getByRole('button', { name: 'List view' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
  })

  it('opens the Add a game window from "+ Add", with its three ways in', async () => {
    configure({ page: () => ({ items: [game('g-1', 'Ashen Gate')] }) })
    await renderLibrary()
    expect(screen.queryByRole('button', { name: 'Library tools' })).toBeNull()
    fireEvent.click(await screen.findByRole('button', { name: 'Add a game' }))
    const dialog = await screen.findByRole('dialog', { name: 'Add a game' })
    expect(
      within(dialog)
        .getAllByRole('tab')
        .map((tab) => tab.querySelector('b')?.textContent),
    ).toEqual(['A game on this PC', 'Scan a folder', 'Find a game'])
    // The old block is gone from the library.
    expect(screen.queryByText('Add a personal collection game')).toBeNull()
    expect(screen.queryByText('Search catalogue & add')).toBeNull()
    expect(
      screen.queryByRole('button', { name: 'Refresh metadata & artwork' }),
    ).toBeNull()
  })

  it('adds a game on this PC: its file, its name, then the store match step with the best match marked', async () => {
    configure({ page: () => ({ items: [game('g-1', 'Ashen Gate')] }) })
    vi.spyOn(manualIpc, 'pickProgram').mockResolvedValue(
      'D:\\Games\\RE9\\re9.exe',
    )
    const add = vi.spyOn(manualIpc, 'add').mockResolvedValue('g-new')
    vi.spyOn(artMatchIpc, 'candidates').mockResolvedValue({
      linked: null,
      candidates: [
        {
          appId: '1',
          title: 'Resident Evil Requiem',
          score: 0.7,
          image: null,
          linked: false,
        },
        {
          appId: '2',
          title: 'Resident Evil 4',
          score: 0.5,
          image: null,
          linked: false,
        },
      ],
    })
    const skip = vi.spyOn(artMatchIpc, 'setSkipped').mockResolvedValue()
    await renderLibrary()
    fireEvent.click(await screen.findByRole('button', { name: 'Add a game' }))
    const dialog = await screen.findByRole('dialog', { name: 'Add a game' })
    // Nothing is added without a game file.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add game' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Choose the game’s program.',
    )
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Choose file…' }),
    )
    // The name starts as the program's file name.
    await waitFor(() =>
      expect(within(dialog).getByLabelText('Name')).toHaveValue('re9'),
    )
    fireEvent.change(within(dialog).getByLabelText('Name'), {
      target: { value: 'Resident evil 9' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add game' }))
    await waitFor(() =>
      expect(add).toHaveBeenCalledWith(
        'Resident evil 9',
        'D:\\Games\\RE9\\re9.exe',
        null,
      ),
    )
    expect(await screen.findByText('Game added')).toBeVisible()
    // Step 2: the Steam games it may be; the closest is marked.
    const matches = await within(dialog).findByRole('group', {
      name: 'Close matches',
    })
    expect(
      within(matches)
        .getAllByRole('button')
        .map((button) => button.getAttribute('aria-label')),
    ).toEqual(['Use Resident Evil Requiem', 'Use Resident Evil 4'])
    expect(within(matches).getAllByText('BEST MATCH')).toHaveLength(1)
    fireEvent.click(within(dialog).getByRole('button', { name: 'Skip match' }))
    await waitFor(() => expect(skip).toHaveBeenCalledWith('g-new', true))
  })

  it('reads a game added again afresh, so a removed (hidden) state is not shown from before', async () => {
    const drift = game('g-new', 'Star Drift')
    configure({ page: () => ({ items: [drift] }) })
    vi.spyOn(manualIpc, 'pickProgram').mockResolvedValue(
      'D:\\Games\\Star Drift\\StarDrift.exe',
    )
    vi.spyOn(manualIpc, 'add').mockResolvedValue('g-new')
    vi.spyOn(artMatchIpc, 'candidates').mockResolvedValue({
      linked: null,
      candidates: [],
    })
    vi.spyOn(artMatchIpc, 'search').mockResolvedValue([])
    // The pane shows the game, so its details are read once (and kept for a minute).
    librarySelection.select(drift)
    await renderLibrary()
    const details = vi.mocked(metadataIpc.details)
    await waitFor(() => expect(details).toHaveBeenCalledWith('g-new'))
    const before = details.mock.calls.length
    fireEvent.click(await screen.findByRole('button', { name: 'Add a game' }))
    const dialog = await screen.findByRole('dialog', { name: 'Add a game' })
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Choose file…' }),
    )
    await waitFor(() =>
      expect(within(dialog).getByLabelText('Name')).toHaveValue('StarDrift'),
    )
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add game' }))
    expect(await screen.findByText('Game added')).toBeVisible()
    await waitFor(() =>
      expect(details.mock.calls.length).toBeGreaterThan(before),
    )
  })
})

describe('library states', () => {
  it('offers a scan when there are no games yet, naming the stores found', async () => {
    configure({
      page: () => ({ items: [], total: 0, unfilteredTotal: 0 }),
    })
    await renderLibrary()
    expect(
      await screen.findByRole('heading', { name: 'No games yet' }),
    ).toBeVisible()
    const stores = await screen.findByRole('list', {
      name: 'Stores on this PC',
    })
    expect(stores).toHaveTextContent('Steam found')
    expect(stores).toHaveTextContent('GOG not installed')
    fireEvent.click(screen.getByRole('button', { name: 'Scan this PC' }))
    await waitFor(() =>
      expect(sourceIpc.start).toHaveBeenCalledWith('steam-main'),
    )
    expect(sourceIpc.start).toHaveBeenCalledTimes(1)
  })

  it('says when the Installed toggle hides every match, with the way back', async () => {
    configure({
      appearance: { libraryInstalledOnly: true },
      page: (_search, installedOnly) =>
        installedOnly
          ? { items: [], total: 0, unfilteredTotal: 12, installedTotal: 0 }
          : {
              items: [game('g-9', 'Zelda-like', {}, false)],
              total: 12,
              unfilteredTotal: 12,
              installedTotal: 0,
            },
    })
    await renderLibrary('/library?q=zelda')
    expect(
      await screen.findByText('No installed games match “zelda”'),
    ).toBeVisible()
    expect(screen.getByText('12 games match in All games.')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Show all games' }))
    await waitFor(() =>
      expect(appearanceIpc.setLibraryView).toHaveBeenCalledWith(
        'recent',
        false,
      ),
    )
    expect(
      await screen.findByRole('article', { name: /Zelda-like/ }),
    ).toBeVisible()
  })

  it('shows a store that failed on its own row, keeps its games and retries it', async () => {
    configure({
      page: () => ({ items: [game('g-1', 'Ashen Gate')] }),
      statuses: [
        {
          ...status('steam-main', 'failed'),
          lastCompletedAt: Date.now() - 2 * 24 * 3_600_000,
        },
      ],
    })
    await renderLibrary('/library?filter=source%3Asteam-main')
    const row = await screen.findByText('Steam games couldn’t be refreshed.')
    const problem = row.closest('.sh-problem-row') as HTMLElement
    expect(problem).toHaveTextContent(
      'Showing the 142 games from the last scan, 2 days ago.',
    )
    expect(screen.getByRole('article', { name: /Ashen Gate/ })).toBeVisible()
    fireEvent.click(within(problem).getByRole('button', { name: 'Retry' }))
    await waitFor(() =>
      expect(sourceIpc.start).toHaveBeenCalledWith('steam-main'),
    )
  })

  it('says how far artwork has got, and that it waits while a game runs', async () => {
    configure({ page: () => ({ items: [game('g-1', 'Ashen Gate')] }) })
    const progress = vi
      .spyOn(metadataIpc, 'artProgress')
      .mockResolvedValue({ done: 42, total: 180, paused: false })
    vi.spyOn(metadataIpc, 'prioritizeArt').mockResolvedValue()
    await renderLibrary()
    expect(await screen.findByText('Getting artwork · 42 of 180')).toBeVisible()
    progress.mockResolvedValue({ done: 42, total: 180, paused: true })
    expect(
      await screen.findByText(
        'Artwork paused while a game runs · 42 of 180',
        undefined,
        { timeout: 3000 },
      ),
    ).toBeVisible()
    // The games on screen are sent so their art comes first.
    await waitFor(() =>
      expect(metadataIpc.prioritizeArt).toHaveBeenCalledWith(['g-1']),
    )
  })

  it('shows no problem row for a store that read everything but cannot confirm its list (EA)', async () => {
    configure({
      page: () => ({ items: [game('g-1', 'Ashen Gate')] }),
      statuses: [
        {
          ...status('steam-main', 'partial'),
          errorCode: 'COVERAGE_UNPROVEN',
        },
      ],
    })
    await renderLibrary()
    await screen.findByRole('article', { name: /Ashen Gate/ })
    expect(screen.queryByText(/couldn’t be read/)).toBeNull()
    expect(document.querySelector('.sh-problem-row')).toBeNull()
  })

  it('reports each store while a scan runs and never blocks the library', async () => {
    configure({
      page: () => ({ items: [game('g-1', 'Ashen Gate')] }),
      statuses: [
        status('steam-main', 'completed'),
        status('gog-main', 'running', 21),
        status('epic-main', 'queued'),
      ],
    })
    await renderLibrary()
    const scan = await screen.findByRole('region', { name: 'Scanning stores' })
    expect(scan).toHaveTextContent('Steam142 games')
    expect(scan).toHaveTextContent('GOGScanning… 21 so far')
    expect(scan).toHaveTextContent('Waiting')
    expect(
      within(scan).getByRole('progressbar', { name: 'Stores scanned' }),
    ).toHaveAttribute('aria-valuenow', '1')
    expect(screen.getByRole('article', { name: /Ashen Gate/ })).toBeVisible()
  })

  it('waits 150 ms before showing skeletons, so fast loads never flash', async () => {
    configure()
    vi.spyOn(libraryIpc, 'page').mockReturnValue(new Promise(() => {}))
    await renderLibrary()
    const loading = await screen.findByRole('status', {
      name: 'Loading library',
    })
    expect(loading.children).toHaveLength(0)
    await waitFor(() => expect(loading.children.length).toBeGreaterThan(0), {
      timeout: 1000,
    })
  })
})

describe('library tiles', () => {
  it('greys only the art of games that are not installed and names every state in words', async () => {
    configure({
      launches: [
        launch('g-run', 'running', { startedAt: Date.now() - 42 * 60_000 }),
        launch('g-start', 'launching'),
      ],
      page: () => ({
        items: [
          game('g-off', 'Neon Harbor', {}, false),
          game('g-conflict', 'Pale Signal', { saveStatus: 'conflict' }),
          game('g-art', 'Dust & Echoes', { saveStatus: 'local' }),
          game('g-run', 'Ashen Gate'),
          game('g-start', 'Iron Orchard', { saveStatus: 'cloud' }),
        ],
      }),
    })
    await renderLibrary()
    const off = await screen.findByRole('article', { name: /Neon Harbor/ })
    expect(off.querySelector('.sh-art')).toHaveClass('sh-art--grey')
    expect(off).toHaveTextContent('Not installed')

    const conflict = screen.getByRole('article', { name: /Pale Signal/ })
    expect(conflict.querySelector('.sh-save-status')).toHaveClass(
      'sh-save-status--conflict',
    )
    expect(conflict).toHaveTextContent('Steam · Save conflict')

    const noArt = screen.getByRole('article', { name: /Dust & Echoes/ })
    expect(noArt.querySelector('.sh-art-fallback')).toHaveTextContent(
      'DEDust & Echoes',
    )
    expect(noArt).toHaveTextContent('Steam · Local only')

    const running = await screen.findByRole('article', {
      name: 'Ashen Gate. Playing now.',
    })
    expect(running).toHaveTextContent('Playing')
    expect(running).toHaveTextContent('Playing now · 42 min')
    expect(
      screen.getByRole('article', { name: /Iron Orchard/ }),
    ).toHaveTextContent('Starting…')
  })

  it('shows a focused game in the pane, picks games for merging and opens details with Enter', async () => {
    configure({
      page: () => ({
        items: [game('g-1', 'Ashen Gate'), game('g-2', 'Ash & Ember')],
      }),
    })
    await renderLibrary()
    const tile = await screen.findByRole('article', { name: /Ashen Gate/ })
    act(() => tile.focus())
    const pane = screen.getByRole('complementary', { name: 'Details' })
    expect(
      await within(pane).findByRole('heading', { name: 'Ashen Gate' }),
    ).toBeVisible()
    expect(tile).toHaveAttribute('aria-current', 'true')
    // The pane never asks Steam; only the details page does.
    expect(extrasIpc.get).not.toHaveBeenCalled()

    // A plain click selects as well, even when focus does not move.
    fireEvent.click(screen.getByRole('article', { name: /Ash & Ember/ }))
    expect(
      await within(pane).findByRole('heading', { name: 'Ash & Ember' }),
    ).toBeVisible()
    fireEvent.click(screen.getByRole('article', { name: /Ash & Ember/ }), {
      ctrlKey: true,
    })
    fireEvent.keyDown(tile, { key: ' ' })
    expect(
      await screen.findByRole('article', {
        name: /Ashen Gate.*Picked for merging/,
      }),
    ).toBeVisible()

    // Enter opens the full details page.
    fireEvent.keyDown(tile, { key: 'Enter' })
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Ashen Gate' }),
    ).toBeVisible()
    expect(screen.getByRole('tab', { name: 'Overview' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
  })
})

describe('hiding a game keeps the place', () => {
  it('stays in Favorites, selects the next game there, and Undo selects it again', async () => {
    let hidden = false
    configure({
      page: () => ({
        items: [
          game('g-1', 'Ashen Gate', { favorite: true }),
          ...(hidden ? [] : [game('g-2', 'Blue Harbor', { favorite: true })]),
          game('g-3', 'Cold Orbit', { favorite: true }),
        ],
      }),
    })
    vi.spyOn(metadataIpc, 'collection').mockImplementation(async (entry) => {
      hidden = !!entry.hidden
    })
    const done = vi.spyOn(toasts, 'done')
    const history = createMemoryHistory({
      initialEntries: ['/library?filter=favorites&q=o'],
    })
    render(<App history={history} />)
    const tile = await screen.findByRole('article', { name: /Blue Harbor/ })
    fireEvent.click(tile)
    const pane = screen.getByRole('complementary', { name: 'Details' })
    await within(pane).findByRole('heading', { name: 'Blue Harbor' })
    fireEvent.click(within(pane).getByRole('button', { name: 'More actions' }))
    fireEvent.click(
      await screen.findByRole('menuitem', { name: 'Hide from library' }),
    )
    expect(
      await within(pane).findByRole('heading', { name: 'Cold Orbit' }),
    ).toBeVisible()
    await waitFor(() =>
      expect(screen.queryByRole('article', { name: /Blue Harbor/ })).toBeNull(),
    )
    expect(history.location.href).toBe('/library?filter=favorites&q=o')
    await waitFor(() => expect(done).toHaveBeenCalled())
    act(() => done.mock.calls.at(-1)![0].action!.run())
    expect(
      await screen.findByRole('article', { name: /Blue Harbor/ }),
    ).toHaveAttribute('aria-current', 'true')
    expect(history.location.href).toBe('/library?filter=favorites&q=o')
  })
})

describe('detail pane game summary', () => {
  async function selectGame(item: LibraryItem) {
    await renderLibrary()
    const tile = await screen.findByRole('article', {
      name: new RegExp(item.title),
    })
    act(() => tile.focus())
    return screen.getByRole('complementary', { name: 'Details' })
  }

  it('plays a game that has one way to start', async () => {
    const item = game('g-1', 'Ashen Gate')
    configure({ page: () => ({ items: [item] }) })
    const pane = await selectGame(item)
    fireEvent.click(await within(pane).findByRole('button', { name: 'Play' }))
    await waitFor(() =>
      expect(playIpc.launch).toHaveBeenCalledWith('g-1', 'g-1-source'),
    )
  })

  it('shows Starting… while the store opens the game', async () => {
    const item = game('g-1', 'Ashen Gate')
    configure({
      page: () => ({ items: [item] }),
      launches: [launch('g-1', 'waiting')],
    })
    const pane = await selectGame(item)
    expect(
      await within(pane).findByText('Steam is opening Ashen Gate'),
    ).toBeVisible()
    expect(
      within(pane).getByRole('button', { name: 'Starting…' }),
    ).toHaveAttribute('aria-busy', 'true')
  })

  it('says Running with the reason Play is unavailable', async () => {
    const item = game('g-1', 'Ashen Gate')
    configure({
      page: () => ({ items: [item] }),
      launches: [
        launch('g-1', 'running', { startedAt: Date.now() - 5 * 60_000 }),
      ],
    })
    const pane = await selectGame(item)
    const running = await within(pane).findByRole('button', {
      name: 'Running · 5 min',
    })
    expect(running).toHaveAttribute('aria-disabled', 'true')
    expect(running).toHaveAccessibleDescription(
      'Saves back up when you close the game.',
    )
  })

  it('asks a running game to close, and offers Force close only once it stays open', async () => {
    const item = game('g-1', 'Ashen Gate')
    const run = launch('g-1', 'running', { startedAt: Date.now() })
    const launches = [run]
    configure({ page: () => ({ items: [item] }), launches })
    const close = vi.spyOn(playIpc, 'close').mockImplementation(async () => {
      launches[0] = { ...run, closing: 'asked' }
      return launches[0]
    })
    const pane = await selectGame(item)
    fireEvent.click(
      await within(pane).findByRole('button', { name: 'Close game' }),
    )
    expect(await within(pane).findByText('Closing…')).toBeVisible()
    expect(close).toHaveBeenCalledWith(run.id)
    expect(
      within(pane).queryByRole('button', { name: 'Force close' }),
    ).toBeNull()
  })

  it('warns before Force close, beside Keep playing, for a game that stays open', async () => {
    const item = game('g-1', 'Ashen Gate')
    const run = launch('g-1', 'running', {
      startedAt: Date.now(),
      closing: 'open',
    })
    const launches = [run]
    configure({ page: () => ({ items: [item] }), launches })
    const force = vi.spyOn(playIpc, 'forceClose').mockResolvedValue()
    const keep = vi.spyOn(playIpc, 'keepOpen').mockImplementation(async () => {
      launches[0] = { ...run, closing: null }
    })
    const pane = await selectGame(item)
    expect(
      await within(pane).findByText(/progress you haven’t saved .* is lost/),
    ).toBeVisible()
    expect(force).not.toHaveBeenCalled()
    fireEvent.click(within(pane).getByRole('button', { name: 'Force close' }))
    await waitFor(() => expect(force).toHaveBeenCalledWith(run.id))
    await waitFor(() =>
      expect(
        within(pane).getByRole('button', { name: 'Keep playing' }),
      ).not.toHaveAttribute('aria-disabled'),
    )
    fireEvent.click(within(pane).getByRole('button', { name: 'Keep playing' }))
    expect(
      await within(pane).findByRole('button', { name: 'Close game' }),
    ).toBeVisible()
    expect(keep).toHaveBeenCalledWith(run.id)
  })

  it('says calmly when Windows refuses to close the game', async () => {
    const item = game('g-1', 'Ashen Gate')
    configure({
      page: () => ({ items: [item] }),
      launches: [launch('g-1', 'running', { closing: 'refused' })],
    })
    const pane = await selectGame(item)
    expect(
      await within(pane).findByText(/Close it from inside the game/),
    ).toBeVisible()
    expect(
      within(pane).queryByRole('button', { name: 'Force close' }),
    ).toBeNull()
  })

  it('offers Cancel while a game is starting', async () => {
    const item = game('g-1', 'Ashen Gate')
    const run = launch('g-1', 'waiting')
    configure({ page: () => ({ items: [item] }), launches: [run] })
    const cancel = vi.spyOn(playIpc, 'cancelStart').mockResolvedValue(true)
    const pane = await selectGame(item)
    fireEvent.click(await within(pane).findByRole('button', { name: 'Cancel' }))
    expect(cancel).toHaveBeenCalledWith(run.id)
  })

  it('says a drive is not connected instead of not installed', async () => {
    const item = game('g-1', 'Ashen Gate')
    item.installations[0]!.driveAway = true
    configure({ page: () => ({ items: [item] }) })
    const pane = await selectGame(item)
    const away = await within(pane).findByRole('button', {
      name: 'Drive not connected',
    })
    expect(away).toHaveAttribute('aria-disabled', 'true')
    expect(within(pane).queryByRole('button', { name: 'Play' })).toBeNull()
    expect(within(pane).queryByText('Not installed')).toBeNull()
  })

  it('offers Locate… and Remove from library for an added game that is gone', async () => {
    const item = game('g-1', 'Ashen Gate', {}, false)
    item.sources[0]!.sourceTypeId = 'manual'
    configure({ page: () => ({ items: [item] }) })
    vi.spyOn(manualIpc, 'uninstaller').mockResolvedValue(null)
    vi.spyOn(manualIpc, 'pickProgram').mockResolvedValue('D:\\New\\game.exe')
    const locate = vi.spyOn(manualIpc, 'locate').mockResolvedValue()
    const pane = await selectGame(item)
    expect(
      await within(pane).findByRole('button', { name: 'Not found' }),
    ).toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(within(pane).getByRole('button', { name: 'Locate…' }))
    await waitFor(() =>
      expect(locate).toHaveBeenCalledWith('g-1', 'D:\\New\\game.exe'),
    )
    fireEvent.click(
      within(pane).getByRole('button', { name: 'Remove from library' }),
    )
    expect(
      await screen.findByRole('dialog', {
        name: 'Remove Ashen Gate from your library?',
      }),
    ).toBeVisible()
  })

  it('keeps a failed start on the game until dismissed, with what the store reported', async () => {
    const item = game('g-1', 'Ashen Gate')
    configure({
      page: () => ({ items: [item] }),
      launches: [
        launch('g-1', 'timed_out', {
          message: 'No verified game process appeared within 120 seconds.',
        }),
      ],
    })
    const pane = await selectGame(item)
    const alert = await within(pane).findByRole('alert')
    expect(alert).toHaveTextContent(
      'Couldn’t start Ashen Gate. No verified game process appeared within 120 seconds.',
    )
    fireEvent.click(within(alert).getByRole('button', { name: 'Dismiss' }))
    expect(within(pane).queryByRole('alert')).toBeNull()
  })

  it('asks first before starting a second game while one is running', async () => {
    const item = game('g-2', 'Iron Orchard')
    configure({
      page: () => ({ items: [item] }),
      launches: [launch('g-1', 'running', { startedAt: Date.now() })],
    })
    const pane = await selectGame(item)
    fireEvent.click(await within(pane).findByRole('button', { name: 'Play' }))
    const dialog = await screen.findByRole('dialog', {
      name: 'Ashen Gate is still running',
    })
    expect(playIpc.launch).not.toHaveBeenCalled()
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Start Iron Orchard' }),
    )
    await waitFor(() => expect(playIpc.launch).toHaveBeenCalled())
  })

  it('tells where to install a game that is not installed', async () => {
    const item = game('g-1', 'Neon Harbor', {}, false)
    configure({ page: () => ({ items: [item] }) })
    const pane = await selectGame(item)
    expect(
      await within(pane).findByText(/Install it in Steam; it shows here once/),
    ).toBeVisible()
    expect(within(pane).queryByRole('button', { name: 'Play' })).toBeNull()
  })
})

describe('Hidden games (owner fix, 2026-11-13)', () => {
  it('has an entry at the bottom of the sidebar only while games are hidden', async () => {
    configure({ page: () => ({ items: [game('g-1', 'Ashen Gate')] }) })
    vi.mocked(libraryIpc.counts).mockResolvedValue({ ...counts, hidden: 0 })
    const first = await renderLibrary()
    expect(screen.queryByRole('link', { name: /Hidden games/ })).toBeNull()
    first.unmount()

    vi.mocked(libraryIpc.counts).mockResolvedValue({ ...counts, hidden: 2 })
    await renderLibrary()
    const entry = await screen.findByRole('link', { name: /Hidden games/ })
    expect(entry).toHaveTextContent('2')
  })

  it('lists each hidden game with Show in library, keeping its favourite and status', async () => {
    configure({
      page: () => ({
        items: [game('g-1', 'Ashen Gate'), game('g-2', 'Pale Signal')],
      }),
    })
    vi.mocked(libraryIpc.counts).mockResolvedValue({ ...counts, hidden: 2 })
    vi.mocked(metadataIpc.details).mockResolvedValue({
      gameId: 'g-2',
      title: 'Pale Signal',
      revision: 4,
      collection: {
        gameId: 'g-2',
        favorite: true,
        status: 'backlog',
        hidden: true,
        updatedAt: 9,
      },
    } as never)
    const save = vi.spyOn(metadataIpc, 'collection').mockResolvedValue()
    const done = vi.spyOn(toasts, 'done')
    await renderLibrary('/library?filter=hidden')
    const list = await screen.findByRole('list', { name: 'Hidden games' })
    expect(within(list).getAllByRole('listitem')).toHaveLength(2)
    fireEvent.click(
      within(list).getByRole('button', {
        name: 'Show Pale Signal in the library',
      }),
    )
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        {
          gameId: 'g-2',
          favorite: true,
          status: 'backlog',
          updatedAt: 9,
          hidden: false,
        },
        4,
      ),
    )
    await waitFor(() =>
      expect(done).toHaveBeenCalledWith({
        title: 'Shown in the library',
        detail: 'Pale Signal',
      }),
    )
  })

  it('goes back to All games once the last hidden game is shown again', async () => {
    configure({ page: () => ({ items: [game('g-1', 'Ashen Gate')] }) })
    vi.mocked(libraryIpc.counts).mockResolvedValue({ ...counts, hidden: 0 })
    await renderLibrary('/library?filter=hidden')
    expect(
      await screen.findByRole('heading', { level: 1, name: /All games/ }),
    ).toBeVisible()
    expect(screen.queryByRole('list', { name: 'Hidden games' })).toBeNull()
  })
})

describe('Aurora soft orbit (D45 AU1)', () => {
  const played = game('g-1', 'Ashen Gate', {
    lastPlayedAt: Date.now() - 9 * 24 * 3_600_000,
    playedMs: 42 * 3_600_000,
    achievementTotal: 50,
    achievementUnlocked: 9,
  })
  const aurora = { activeThemeId: 'aurora', resolvedThemeId: 'aurora' }

  it('shows the Continue playing banner and landscape cards with the title on the art', async () => {
    configure({
      appearance: aurora,
      page: () => ({ items: [played, game('g-2', 'Star Drift')], total: 2 }),
    })
    await renderLibrary()
    const banner = await screen.findByRole('region', { name: 'Ashen Gate' })
    expect(within(banner).getByText('CONTINUE PLAYING')).toBeTruthy()
    expect(
      within(banner).getByText('42 h played · last played 9 days ago'),
    ).toBeTruthy()
    expect(within(banner).getByRole('button', { name: /Play/ })).toBeTruthy()
    const scroller = screen.getByRole('region', { name: 'Game library' })
    expect(scroller.dataset.landscape).toBe('true')
    const card = within(scroller).getByRole('article', { name: /Star Drift/ })
    expect(card.classList.contains('sh-tile--landscape')).toBe(true)
    expect(card.querySelector('.sh-landscape__text')?.textContent).toContain(
      'Star Drift',
    )
    fireEvent.click(within(banner).getByRole('button', { name: 'Details' }))
    await screen.findByRole('heading', { level: 1, name: 'Ashen Gate' })
  })

  it('shows achievements and play time as rings in the peek card', async () => {
    configure({
      appearance: aurora,
      page: () => ({ items: [played], total: 1 }),
    })
    await renderLibrary()
    fireEvent.click(
      await within(
        screen.getByRole('region', { name: 'Game library' }),
      ).findByRole('article', { name: /Ashen Gate/ }),
    )
    const pane = await screen.findByRole('complementary', { name: 'Details' })
    const rings = await within(pane).findByRole('group', { name: 'Progress' })
    expect(within(rings).getByText('18%')).toBeTruthy()
    expect(within(rings).getByText('9 of 50')).toBeTruthy()
    expect(within(rings).getByText('42 h')).toBeTruthy()
    expect(within(rings).queryByText('Time to beat')).toBeNull()
    expect(within(pane).getByText('LAST PLAYED')).toBeTruthy()
  })

  it('hides the peek card rings below two rings of data and keeps the play time as a line', async () => {
    const onlyPlayed = game('g-1', 'Ashen Gate', {
      lastPlayedAt: Date.now() - 9 * 24 * 3_600_000,
      playedMs: 11 * 3_600_000,
    })
    configure({
      appearance: aurora,
      page: () => ({ items: [onlyPlayed], total: 1 }),
    })
    await renderLibrary()
    fireEvent.click(
      await within(
        screen.getByRole('region', { name: 'Game library' }),
      ).findByRole('article', { name: /Ashen Gate/ }),
    )
    const pane = await screen.findByRole('complementary', { name: 'Details' })
    const line = (await within(pane).findByText('PLAY TIME')).parentElement!
    expect(within(line).getByText('11 h')).toBeTruthy()
    expect(within(pane).queryByRole('group', { name: 'Progress' })).toBeNull()
  })

  it('lists games as numbered tracks with store, played, last played and saves in Studio (D56)', async () => {
    configure({
      appearance: {
        activeThemeId: 'studio',
        resolvedThemeId: 'studio',
        libraryLayout: 'detailed_list',
      },
      page: () => ({
        items: [played, game('g-2', 'Star Drift')],
        total: 2,
      }),
    })
    await renderLibrary()
    const rows = await screen.findAllByRole('article')
    expect(rows).toHaveLength(2)
    const first = rows[0]!
    expect(first).toHaveClass('sh-row--studio')
    expect(first.querySelector('.sh-row__no')).toHaveTextContent('01')
    expect(rows[1]!.querySelector('.sh-row__no')).toHaveTextContent('02')
    expect(first.querySelector('.sh-row__store')).toHaveTextContent('Steam')
    expect(first.querySelector('.sh-row__num')).toHaveTextContent('42 h')
    expect(first.querySelector('.sh-row__saves')).toHaveTextContent(
      /backed up/i,
    )
    expect(rows[1]!.querySelector('.sh-row__num')).toHaveTextContent('—')
    // The column titles sit above the rows.
    expect(document.querySelector('.sh-columns')).toHaveTextContent('TITLE')
  })

  it('Studio’s no-results card says Nothing matches and offers the Store’s search (ST14)', async () => {
    configure({
      appearance: {
        activeThemeId: 'studio',
        resolvedThemeId: 'studio',
        libraryLayout: 'detailed_list',
      },
      page: () => ({ items: [], total: 0, unfilteredTotal: 12 }),
    })
    await renderLibrary('/library?q=zelda')
    expect(await screen.findByText('Nothing matches “zelda”')).toBeVisible()
    expect(
      screen.getByText('Check the spelling, or search the Store instead.'),
    ).toBeVisible()
    expect(
      screen.getByRole('button', { name: 'Search the Store' }),
    ).toBeVisible()
    expect(screen.getByRole('button', { name: 'Clear search' })).toBeVisible()
  })

  it('keeps the grid a grid in Studio', async () => {
    configure({
      appearance: {
        activeThemeId: 'studio',
        resolvedThemeId: 'studio',
        libraryLayout: 'cover_grid',
      },
      page: () => ({ items: [played], total: 1 }),
    })
    await renderLibrary()
    await screen.findByRole('article', { name: /Ashen Gate/ })
    expect(document.querySelector('.sh-columns')).toBeNull()
    expect(document.querySelector('.sh-row--studio')).toBeNull()
  })

  it('keeps covers and no banner in Obsidian', async () => {
    configure({ page: () => ({ items: [played], total: 1 }) })
    await renderLibrary()
    const scroller = await screen.findByRole('region', { name: 'Game library' })
    expect(scroller.dataset.landscape).toBeUndefined()
    expect(screen.queryByText('CONTINUE PLAYING')).toBeNull()
  })
})
