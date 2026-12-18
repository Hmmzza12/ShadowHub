import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'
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
import { appearanceIpc, fallbackAppearance } from '@/lib/appearance-ipc'
import { authIpc, type AuthState } from '@/lib/auth-ipc'
import { cloudIpc } from '@/lib/cloud-ipc'
import { collectionsIpc, type UserCollection } from '@/lib/collections-ipc'
import {
  libraryIpc,
  playIpc,
  type LibraryCounts,
  type LibraryItem,
  type LaunchStatus,
} from '@/lib/ipc'
import { metadataIpc } from '@/lib/metadata-ipc'
import { storeIpc } from '@/lib/store-ipc'
import { defaultUiPreferences, uiIpc } from '@/lib/ui-ipc'
import { windowIpc } from '@/lib/window-ipc'
import { ProfileCard } from './profile-card'

function game(id: string, title: string): LibraryItem {
  return {
    id,
    title,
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
        state: 'installed',
      },
    ],
  }
}

function collection(id: string, name: string, gameCount = 0): UserCollection {
  return { id, name, gameCount, createdAt: 1, updatedAt: 1 }
}

const baseCounts: LibraryCounts = {
  all: 1248,
  recent: 15,
  favorites: 29,
  installed: 96,
  wanted: 2,
  backlog: 7,
  playing: 1,
  completed: 41,
  sources: [
    { sourceInstanceId: 'steam-main', displayName: 'Steam', count: 1248 },
    { sourceInstanceId: 'epic-main', displayName: 'Epic Games', count: 412 },
  ],
}

let collections: UserCollection[]

function configure(
  options: {
    counts?: LibraryCounts
    failing?: string[]
    running?: LaunchStatus
    auth?: Partial<AuthState>
  } = {},
) {
  collections = [
    collection('c-1', 'Completed', 3),
    collection('c-2', 'Next up', 5),
  ]
  vi.spyOn(appearanceIpc, 'state').mockResolvedValue(fallbackAppearance)
  vi.spyOn(appearanceIpc, 'setDetailPaneOpen').mockImplementation(
    async (open) => ({ ...fallbackAppearance, detailPaneOpen: open }),
  )
  vi.spyOn(libraryIpc, 'page').mockImplementation(
    async (_offset, _limit, _filter, search = '') => {
      const all = [game('g-1', 'Ashen Gate'), game('g-2', 'Ash & Ember')]
      const items = search
        ? all.filter((g) => g.title.toLowerCase().includes(search))
        : []
      return { revision: 1, total: items.length, items }
    },
  )
  vi.spyOn(libraryIpc, 'revision').mockResolvedValue(1)
  vi.spyOn(libraryIpc, 'counts').mockResolvedValue(options.counts ?? baseCounts)
  vi.spyOn(libraryIpc, 'sourceStatuses').mockResolvedValue(
    (options.failing ?? []).map((sourceInstanceId) => ({
      runId: `run-${sourceInstanceId}`,
      sourceInstanceId,
      state: 'failed',
      errorMessage: 'unreadable',
    })) as never,
  )
  vi.spyOn(collectionsIpc, 'list').mockImplementation(async () => collections)
  vi.spyOn(collectionsIpc, 'create').mockImplementation(async (name) => {
    if (name.trim().toLowerCase() === 'next up')
      throw 'A collection with this name already exists.'
    const made = collection('c-new', name.trim())
    collections = [...collections, made]
    return made
  })
  vi.spyOn(collectionsIpc, 'rename').mockImplementation(async (id, name) => {
    collections = collections.map((c) => (c.id === id ? { ...c, name } : c))
    return collections.find((c) => c.id === id)!
  })
  vi.spyOn(collectionsIpc, 'remove').mockImplementation(async (id) => {
    collections = collections.filter((c) => c.id !== id)
  })
  vi.spyOn(authIpc, 'state').mockResolvedValue({
    status: 'signed_out',
    error: null,
    email: null,
    methods: [],
    factors: [],
    recovery: false,
    ...options.auth,
  })
  vi.spyOn(cloudIpc, 'view').mockResolvedValue({
    account: null,
    bindings: [],
    busy: false,
    productionReady: false,
    localHeads: {},
  })
  vi.spyOn(playIpc, 'statuses').mockResolvedValue(
    options.running ? [options.running] : [],
  )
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
  vi.spyOn(metadataIpc, 'details').mockResolvedValue({
    gameId: 'g-1',
    title: 'Ashen Gate',
  } as never)
  vi.spyOn(windowIpc, 'isMaximized').mockResolvedValue(false)
  vi.spyOn(windowIpc, 'toggleMaximize').mockResolvedValue(true)
  vi.spyOn(windowIpc, 'minimize').mockResolvedValue()
  vi.spyOn(windowIpc, 'close').mockResolvedValue()
  vi.spyOn(windowIpc, 'startDrag').mockResolvedValue()
}

async function renderApp(path = '/library') {
  const view = render(
    <App history={createMemoryHistory({ initialEntries: [path] })} />,
  )
  await screen.findByRole('navigation', { name: 'Library' })
  return view
}

const sidebar = () => screen.getByRole('navigation', { name: 'Library' })

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('sidebar', () => {
  beforeEach(() => configure())

  it('shows lists, statuses and stores with counts, and marks the current list', async () => {
    await renderApp()
    const nav = sidebar()
    const all = await within(nav).findByRole('link', {
      name: 'All games, 1,248',
    })
    expect(all).toHaveAttribute('aria-current', 'page')
    expect(
      within(nav).getByRole('link', { name: 'Epic Games, 412' }),
    ).toBeVisible()

    // Statuses are their own group; a collection called "Completed" stays a collection.
    const status = within(nav).getByRole('region', { name: 'Status' })
    expect(
      within(status).getByRole('link', { name: 'Beaten, 41' }),
    ).toBeVisible()
    const own = within(nav).getByRole('region', { name: 'Collections' })
    expect(
      await within(own).findByRole('link', { name: 'Completed, 3' }),
    ).toHaveAttribute('href', '/library?filter=collection%3Ac-1')

    fireEvent.click(within(nav).getByRole('link', { name: 'Favorites, 29' }))
    await waitFor(() =>
      expect(
        within(nav).getByRole('link', { name: 'Favorites, 29' }),
      ).toHaveAttribute('aria-current', 'page'),
    )
    expect(nav.querySelectorAll('[aria-current="page"]')).toHaveLength(1)
  })

  it('follows the list in the URL and leaves out stores with no games', async () => {
    configure({
      counts: {
        ...baseCounts,
        sources: [
          ...baseCounts.sources,
          { sourceInstanceId: 'ea-local', displayName: 'EA App', count: 0 },
          {
            sourceInstanceId: 'gog-local',
            displayName: 'GOG Galaxy',
            count: 0,
          },
        ],
      },
      failing: ['gog-local'],
    })
    await renderApp('/library?filter=installed')
    const nav = await screen.findByRole('navigation', { name: 'Library' })
    expect(
      within(nav).getByRole('link', { name: 'Installed, 96' }),
    ).toHaveAttribute('aria-current', 'page')
    expect(
      within(nav).getByRole('link', { name: 'All games, 1,248' }),
    ).not.toHaveAttribute('aria-current')
    const stores = within(nav).getByRole('region', { name: 'Sources' })
    expect(within(stores).queryByRole('link', { name: /EA App/ })).toBeNull()
    // A store that failed stays visible so the problem can be seen.
    expect(
      within(stores).getByRole('link', { name: "GOG Galaxy, couldn't read" }),
    ).toBeVisible()
  })

  it('shows the first stores and "Show all", and marks a store that failed', async () => {
    configure({
      counts: {
        ...baseCounts,
        sources: Array.from({ length: 12 }, (_, index) => ({
          sourceInstanceId: `s-${index}`,
          displayName: `Store ${String(index).padStart(2, '0')}`,
          count: 1000 + index,
        })),
      },
      failing: ['s-1'],
    })
    await renderApp()
    const stores = await within(sidebar()).findByRole('region', {
      name: 'Sources',
    })
    expect(within(stores).getAllByRole('link')).toHaveLength(5)
    expect(
      within(stores).getByRole('link', { name: "Store 01, couldn't read" }),
    ).toHaveTextContent('Couldn’t read')
    const more = within(stores).getByRole('button', {
      name: 'Show all 12 sources',
    })
    expect(more).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(more)
    expect(within(stores).getAllByRole('link')).toHaveLength(12)
  })

  it('shows emulator games as one Emulators row, opened into one row per system with a text tag', async () => {
    configure({
      counts: {
        ...baseCounts,
        sources: [
          { sourceInstanceId: 'steam-local', displayName: 'Steam', count: 3 },
          {
            sourceInstanceId: 'emulation-local',
            displayName: 'Emulators',
            count: 5,
          },
          { sourceInstanceId: 'rpcs3-local', displayName: 'RPCS3', count: 2 },
        ],
        systems: [
          { platform: 'playstation-2', count: 4 },
          { platform: 'playstation-3', count: 2 },
        ],
        emulators: 6,
      },
    })
    await renderApp()
    const sources = await within(sidebar()).findByRole('region', {
      name: 'Sources',
    })
    // One row for both emulator libraries, sorted above Steam by its count; RPCS3 has no row of its own.
    expect(within(sources).queryByRole('link', { name: /RPCS3/ })).toBeNull()
    const emulators = within(sources).getByRole('button', {
      name: 'Emulators, 6',
    })
    expect(emulators).toHaveAttribute('aria-expanded', 'false')
    expect(
      emulators.compareDocumentPosition(
        within(sources).getByRole('link', { name: 'Steam, 3' }),
      ) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    fireEvent.click(emulators)
    const ps2 = within(sources).getByRole('link', {
      name: 'PlayStation 2, 4',
    })
    expect(ps2).toHaveAttribute(
      'href',
      expect.stringContaining('platform%3Aplaystation-2'),
    )
    expect(ps2).toHaveTextContent('PS2')
    expect(
      within(sources).getByRole('link', { name: 'PlayStation 3, 2' }),
    ).toHaveTextContent('PS3')
  })

  it('creates a collection, with an inline error for a name in use', async () => {
    await renderApp()
    fireEvent.click(
      await within(sidebar()).findByRole('button', { name: 'New collection' }),
    )
    const name = within(sidebar()).getByRole('textbox', {
      name: 'Collection name',
    })
    expect(name).toHaveFocus()

    fireEvent.change(name, { target: { value: 'Next up' } })
    fireEvent.submit(name)
    await waitFor(() => expect(name).toHaveAttribute('aria-invalid', 'true'))
    expect(name).toHaveAccessibleDescription(
      'A collection with this name already exists.',
    )

    fireEvent.change(name, { target: { value: 'Couch co-op' } })
    expect(name).not.toHaveAttribute('aria-invalid')
    fireEvent.submit(name)
    await waitFor(() =>
      expect(collectionsIpc.create).toHaveBeenLastCalledWith('Couch co-op'),
    )
    expect(
      await within(sidebar()).findByRole('link', { name: 'Couch co-op, 0' }),
    ).toHaveAttribute('aria-current', 'page')
  })

  it('renames and deletes a collection; deleting asks first and keeps the games', async () => {
    await renderApp()
    fireEvent.click(
      await within(sidebar()).findByRole('button', { name: 'Edit Next up' }),
    )
    const dialog = screen.getByRole('dialog', { name: 'Edit collection' })
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus()
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Name' }), {
      target: { value: 'After hours' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(collectionsIpc.rename).toHaveBeenCalledWith('c-2', 'After hours'),
    )
    expect(
      await within(sidebar()).findByRole('link', { name: 'After hours, 5' }),
    ).toBeVisible()

    fireEvent.click(
      within(sidebar()).getByRole('button', { name: 'Edit After hours' }),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Delete…' }))
    const confirm = screen.getByRole('dialog', {
      name: 'Delete “After hours”?',
    })
    expect(confirm).toHaveAccessibleDescription(
      'The games stay in your library. Only the collection is removed.',
    )
    expect(
      within(confirm).getByRole('button', { name: 'Cancel' }),
    ).toHaveFocus()
    fireEvent.click(
      within(confirm).getByRole('button', { name: 'Delete collection' }),
    )
    await waitFor(() =>
      expect(collectionsIpc.remove).toHaveBeenCalledWith('c-2'),
    )
    await waitFor(() =>
      expect(
        within(sidebar()).queryByRole('link', { name: /After hours/ }),
      ).toBeNull(),
    )
  })
})

describe('profile card', () => {
  it('says "Local only" with "Sign in" when signed out', async () => {
    configure()
    await renderApp()
    // The rail and the (closed) full sidebar both carry the card; the rail is the first.
    const card = (await screen.findAllByTitle('This PC · Local only'))[0]!
    expect(within(card).getByRole('link', { name: 'Sign in' })).toHaveAttribute(
      'href',
      '/settings?page=account',
    )
  })

  it.each([
    [{ kind: 'free', name: 'shadow' } as const, 'Free account · Cloud off'],
    [
      {
        kind: 'cloud',
        name: 'shadow',
        lastSync: Date.now() - 120_000,
      } as const,
      'Cloud · Synced 2 min ago',
    ],
    [
      { kind: 'plus', name: 'shadow', lastSync: Date.now() - 120_000 } as const,
      'Cloud Plus · Synced 2 min ago',
    ],
    [{ kind: 'offline', name: 'shadow' } as const, 'Cloud paused · offline'],
  ])('shows the %o account state', async (state, text) => {
    configure()
    const root = createRootRoute({
      component: () => <ProfileCard state={state} />,
    })
    const router = createRouter({
      routeTree: root.addChildren([
        createRoute({ getParentRoute: () => root, path: '/settings' }),
      ]),
      history: createMemoryHistory({ initialEntries: ['/'] }),
    })
    render(
      <QueryClientProvider client={new QueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    )
    expect(await screen.findByText(text)).toBeVisible()
    expect(screen.getByText('shadow')).toBeVisible()
    expect(screen.queryByRole('link', { name: 'Sign in' })).toBeNull()
    // The card opens the profile page.
    expect(
      screen.getByRole('link', { name: 'shadow, your profile' }),
    ).toHaveAttribute('href', '/settings?page=profile')
  })
})

describe('title bar', () => {
  it('drives the window and starts a native drag from empty space only', async () => {
    configure()
    await renderApp()
    const bar = document.querySelector<HTMLElement>('.sh-titlebar')!
    fireEvent.click(within(bar).getByRole('button', { name: 'Minimize' }))
    expect(windowIpc.minimize).toHaveBeenCalled()
    fireEvent.click(within(bar).getByRole('button', { name: 'Maximize' }))
    expect(
      await within(bar).findByRole('button', { name: 'Restore' }),
    ).toBeVisible()
    fireEvent.click(within(bar).getByRole('button', { name: 'Close' }))
    expect(windowIpc.close).toHaveBeenCalled()

    fireEvent.mouseDown(within(bar).getByRole('img', { name: 'SHADOW HUB' }), {
      button: 0,
      detail: 1,
    })
    expect(windowIpc.startDrag).toHaveBeenCalledTimes(1)
    fireEvent.mouseDown(within(bar).getByRole('button', { name: 'Settings' }), {
      button: 0,
      detail: 1,
    })
    expect(windowIpc.startDrag).toHaveBeenCalledTimes(1)
  })

  it('shows the game SHADOW HUB is running', async () => {
    configure({
      running: {
        id: 'l-1',
        gameId: 'g-1',
        associationId: 'g-1-source',
        state: 'running',
        message: '',
        candidates: [],
        sessionId: 's-1',
        startedAt: Date.now() - 42 * 60_000,
      },
    })
    await renderApp()
    expect(await screen.findByText('Playing Ashen Gate · 42 min')).toBeVisible()
  })
})

describe('detail pane', () => {
  it('starts on "Select a game" and remembers when it is hidden', async () => {
    configure()
    await renderApp()
    const pane = await screen.findByRole('complementary', { name: 'Details' })
    expect(
      within(pane).getByRole('heading', { name: 'Select a game' }),
    ).toBeVisible()
    fireEvent.click(within(pane).getByRole('button', { name: 'Hide details' }))
    expect(appearanceIpc.setDetailPaneOpen).toHaveBeenCalledWith(false)
    const show = await screen.findByRole('button', { name: 'Show details' })
    expect(show).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(show)
    expect(appearanceIpc.setDetailPaneOpen).toHaveBeenLastCalledWith(true)
  })

  it('is a drawer between 1000 and 1279 px: closed until asked, Esc closes it', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(max-width: 1279px)',
      media: query,
      addEventListener() {},
      removeEventListener() {},
    }))
    configure()
    await renderApp()
    fireEvent.click(await screen.findByRole('button', { name: 'Show details' }))
    expect(screen.getByRole('complementary', { name: 'Details' })).toBeVisible()
    expect(appearanceIpc.setDetailPaneOpen).not.toHaveBeenCalled()
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() =>
      expect(
        screen.queryByRole('complementary', { name: 'Details' }),
      ).toBeNull(),
    )
  })
})

describe('Ctrl K', () => {
  async function openPalette() {
    configure()
    await renderApp()
    const opener = await within(sidebar()).findByRole('link', {
      name: 'All games, 1,248',
    })
    opener.focus()
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
    const dialog = await screen.findByRole('dialog', {
      name: 'Search everything',
    })
    const input = within(dialog).getByRole('combobox')
    return { dialog, input, opener }
  }

  it('lists games, then collections, then actions, with matches underlined', async () => {
    const { dialog, input } = await openPalette()
    expect(input).toHaveFocus()
    fireEvent.change(input, { target: { value: 'ash' } })
    await waitFor(() =>
      expect(
        within(dialog)
          .getAllByRole('option')
          .map((o) => o.textContent),
      ).toEqual([
        expect.stringContaining('Ashen Gate'),
        expect.stringContaining('Ash & Ember'),
      ]),
    )
    const options = within(dialog).getAllByRole('option')
    expect(options[0]!.querySelector('mark')).toHaveTextContent('Ash')
    expect(options[0]).toHaveAttribute('aria-selected', 'true')
  })

  it('moves with the arrows, wraps, and opens a collection with Enter', async () => {
    const { dialog, input } = await openPalette()
    fireEvent.change(input, { target: { value: 'next' } })
    await within(dialog).findByRole('option', { name: /Next up/ })
    const ids = within(dialog)
      .getAllByRole('option')
      .map((o) => o.id)
    expect(input).toHaveAttribute('aria-activedescendant', ids[0])
    fireEvent.keyDown(input, { key: 'ArrowUp' })
    expect(input).toHaveAttribute('aria-activedescendant', ids.at(-1))
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() =>
      expect(
        within(sidebar()).getByRole('link', { name: 'Next up, 5' }),
      ).toHaveAttribute('aria-current', 'page'),
    )
    expect(
      screen.queryByRole('dialog', { name: 'Search everything' }),
    ).toBeNull()
  })

  it('writes what Enter and Ctrl+Enter do on the game row you are on, and only on that row (ST12)', async () => {
    const { dialog, input } = await openPalette()
    fireEvent.change(input, { target: { value: 'ash' } })
    const first = await within(dialog).findByRole('option', {
      name: /Ashen Gate/,
    })
    expect(first.querySelector('.sh-palette__hint')).toHaveTextContent(
      'Enter details · Ctrl+Enter play',
    )
    const second = within(dialog).getByRole('option', { name: /Ash & Ember/ })
    expect(second.querySelector('.sh-palette__hint')).toBeNull()
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    expect(
      within(dialog)
        .getByRole('option', { name: /Ash & Ember/ })
        .querySelector('.sh-palette__hint'),
    ).not.toBeNull()
    expect(first.querySelector('.sh-palette__hint')).toBeNull()
  })

  it('plays with Ctrl+Enter when the game has one way to launch', async () => {
    const { dialog, input } = await openPalette()
    fireEvent.change(input, { target: { value: 'ashen' } })
    await within(dialog).findByRole('option', { name: /Ashen Gate/ })
    fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true })
    await waitFor(() =>
      expect(playIpc.launch).toHaveBeenCalledWith('g-1', 'g-1-source'),
    )
  })

  it('says when nothing matches and keeps the input focused', async () => {
    const { dialog, input } = await openPalette()
    fireEvent.change(input, { target: { value: 'zeldaa' } })
    expect(
      await within(dialog).findByText('Nothing matches “zeldaa”'),
    ).toBeVisible()
    expect(input).toHaveFocus()
  })

  it('closes with Esc and gives focus back', async () => {
    const { dialog, opener } = await openPalette()
    act(() => {
      fireEvent(dialog, new Event('cancel', { cancelable: true }))
    })
    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', { name: 'Search everything' }),
      ).toBeNull(),
    )
    expect(opener).toHaveFocus()
  })
})

describe('premium sidebar (OB1, D51)', () => {
  beforeEach(() => configure())

  it('uses the final group titles, and DISCOVER opens the Store and Wishlist pages with the sidebar kept', async () => {
    await renderApp()
    const nav = sidebar()
    await within(nav).findByRole('link', { name: 'Epic Games, 412' })
    expect(
      within(nav)
        .getAllByRole('region')
        .map((region) => region.getAttribute('aria-label')),
    ).toEqual(['Library', 'Discover', 'Status', 'Sources', 'Collections'])
    const discover = within(nav).getByRole('region', { name: 'Discover' })
    vi.spyOn(storeIpc, 'wishlist').mockResolvedValue({
      entries: [],
      offline: false,
      notice: null,
    })
    fireEvent.click(within(discover).getByRole('link', { name: /^Wishlist/ }))
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Wishlist' }),
    ).toBeVisible()
    expect(await screen.findByText('Your wishlist is empty.')).toBeVisible()
    expect(
      within(sidebar()).getByRole('link', { name: /^Wishlist/ }),
    ).toHaveAttribute('aria-current', 'page')
  })
})

describe('the slim rail and the full sidebar over the content (D53)', () => {
  const flyoutName = 'Library, expanded'
  const open = (pinned = false) => {
    configure()
    const saved: unknown[] = []
    vi.spyOn(uiIpc, 'get').mockResolvedValue({
      ...defaultUiPreferences,
      sidebarPinned: pinned,
    })
    vi.spyOn(uiIpc, 'save').mockImplementation(async (preferences) => {
      saved.push(preferences)
      return preferences
    })
    return saved
  }

  it('shows the rail by default; the full sidebar is out of reach until it is opened', async () => {
    open()
    await renderApp()
    expect(screen.queryByRole('navigation', { name: flyoutName })).toBeNull()
    const toggle = screen.getByRole('button', { name: 'Show the full sidebar' })
    expect(toggle).toHaveAttribute('aria-controls', 'sh-flyout')
    // Icons carry their names and counts for tooltips and screen readers.
    expect(
      await within(sidebar()).findByRole('link', { name: 'All games, 1,248' }),
    ).toHaveAttribute('title', 'All games')
  })

  it('draws icons, not letters, for the library and status entries, and Settings sits above the profile (D58)', async () => {
    open()
    await renderApp()
    const rail = sidebar()
    await within(rail).findByRole('link', { name: 'All games, 1,248' })
    // Backlog, Playing and Completed are the list, play and check icons: no more B, P, C.
    for (const name of [
      /^Want to play, /,
      /^Playing, /,
      /^Beaten, /,
      /^Favorites, /,
    ]) {
      // The first match is the library's own entry (a collection may share a name).
      const icon = within(rail)
        .getAllByRole('link', { name })[0]!
        .querySelector('.sh-nav-item__icon')!
      expect(icon.querySelector('svg')).not.toBeNull()
      expect(icon.textContent).toBe('')
    }
    // Every entry has an accessible name and a tooltip.
    const entries = within(rail)
      .getAllByRole('link')
      .filter((link) => link.classList.contains('sh-nav-item'))
    for (const link of entries) {
      expect(link.getAttribute('aria-label') ?? link.textContent).toBeTruthy()
      expect(link.getAttribute('title')).toBeTruthy()
    }
    // D87: a store has its own mark in its tile (the official one, in the text colour, no letter), with the
    // store's name as its tooltip. Console logos stay out.
    const stores = within(rail).getByRole('region', { name: 'Sources' })
    const steam = within(stores)
      .getByRole('link', { name: /^Steam/ })
      .querySelector('.sh-nav-item__icon')!
    expect(steam.querySelector('svg path')).not.toBeNull()
    expect(steam.querySelector('[title="Steam"]')).not.toBeNull()
    expect(steam.textContent).toBe('')
    // Settings is in the rail, last of the links.
    expect(entries[entries.length - 1]).toHaveAccessibleName('Settings')
  })

  it('keeps the real counts in the names, and in the full sidebar, where they are exact up to 999 and read 999+ above; the rail draws no badge of them (D71)', async () => {
    open()
    // Both sides of the cap: 999 is shown as it is, 1,000 reads 999+.
    configure({
      counts: { ...baseCounts, backlog: 0, playing: 999, completed: 1000 },
    })
    await renderApp()
    const epic = await within(sidebar()).findByRole('link', {
      name: 'Epic Games, 412',
    })
    // The number is in the name for screen readers; a tooltip says what the icon is. The count itself is only
    // drawn by the full sidebar (the rail's stylesheet leaves it out: see shell-rows.test.ts).
    expect(epic).toHaveAttribute('title', 'Epic Games')
    expect(epic.querySelector('.sh-nav-item__count')).toHaveAttribute(
      'aria-hidden',
      'true',
    )
    fireEvent.click(
      screen.getByRole('button', { name: 'Show the full sidebar' }),
    )
    const full = await screen.findByRole('navigation', { name: flyoutName })
    const countOf = (name: string) =>
      within(full)
        .getAllByRole('link', { name })[0]!
        .querySelector('.sh-nav-item__count')!.textContent
    expect(countOf('Epic Games, 412')).toBe('412')
    expect(countOf('Favorites, 29')).toBe('29')
    expect(countOf('Playing, 999')).toBe('999')
    expect(countOf('Beaten, 1,000')).toBe('999+')
    expect(countOf('All games, 1,248')).toBe('999+')
    expect(countOf('Want to play, 0')).toBe('0')
  })

  it('opens on click, keeps the keyboard inside, and Esc closes it and returns to the button', async () => {
    open()
    await renderApp()
    const toggle = screen.getByRole('button', { name: 'Show the full sidebar' })
    fireEvent.click(toggle)
    const full = await screen.findByRole('navigation', { name: flyoutName })
    expect(
      within(full).getByRole('link', { name: 'All games, 1,248' }),
    ).toBeVisible()
    // Only one of the two lists is exposed at a time.
    expect(screen.queryByRole('navigation', { name: 'Library' })).toBeNull()
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() =>
      expect(screen.queryByRole('navigation', { name: flyoutName })).toBeNull(),
    )
    expect(screen.getByRole('navigation', { name: 'Library' })).toBeVisible()
    await waitFor(() => expect(toggle).toHaveFocus())
  })

  it('opens after the mouse rests on the rail for 150 ms, and closes when it leaves', async () => {
    open()
    const { container } = await renderApp()
    const host = container.querySelector('.sh-rail-host')!
    fireEvent.mouseEnter(host)
    expect(screen.queryByRole('navigation', { name: flyoutName })).toBeNull()
    expect(
      await screen.findByRole('navigation', { name: flyoutName }),
    ).toBeVisible()
    fireEvent.mouseLeave(host)
    await waitFor(() =>
      expect(screen.queryByRole('navigation', { name: flyoutName })).toBeNull(),
    )
    // A pass over the rail shorter than 150 ms opens nothing.
    fireEvent.mouseEnter(host)
    fireEvent.mouseLeave(host)
    await new Promise((resolve) => setTimeout(resolve, 250))
    expect(screen.queryByRole('navigation', { name: flyoutName })).toBeNull()
  })

  it('toggles with Ctrl B and closes after a link is followed', async () => {
    open()
    await renderApp()
    fireEvent.keyDown(window, { key: 'b', ctrlKey: true })
    const full = await screen.findByRole('navigation', { name: flyoutName })
    fireEvent.click(within(full).getByRole('link', { name: 'Favorites, 29' }))
    await waitFor(() =>
      expect(screen.queryByRole('navigation', { name: flyoutName })).toBeNull(),
    )
    fireEvent.keyDown(window, { key: 'b', ctrlKey: true })
    expect(
      await screen.findByRole('navigation', { name: flyoutName }),
    ).toBeVisible()
    fireEvent.keyDown(window, { key: 'b', ctrlKey: true })
    await waitFor(() =>
      expect(screen.queryByRole('navigation', { name: flyoutName })).toBeNull(),
    )
  })

  it('stays open when pinned, remembers the pin, and Ctrl B lets it go', async () => {
    const saved = open(true)
    render(
      <App history={createMemoryHistory({ initialEntries: ['/library'] })} />,
    )
    const full = await screen.findByRole('navigation', { name: flyoutName })
    const pin = within(full).getByRole('button', { name: /Pinned/ })
    expect(pin).toHaveAttribute('aria-pressed', 'true')
    // Esc and following a link leave a pinned sidebar open.
    fireEvent.keyDown(window, { key: 'Escape' })
    fireEvent.click(
      await within(full).findByRole('link', { name: 'Favorites, 29' }),
    )
    expect(screen.getByRole('navigation', { name: flyoutName })).toBeVisible()
    fireEvent.keyDown(window, { key: 'b', ctrlKey: true })
    await waitFor(() =>
      expect(saved).toContainEqual(
        expect.objectContaining({ sidebarPinned: false }),
      ),
    )
  })

  it('pins the sidebar open from the button', async () => {
    const saved = open()
    await renderApp()
    fireEvent.click(
      screen.getByRole('button', { name: 'Show the full sidebar' }),
    )
    const full = await screen.findByRole('navigation', { name: flyoutName })
    fireEvent.click(within(full).getByRole('button', { name: 'Pin' }))
    await waitFor(() =>
      expect(saved).toContainEqual(
        expect.objectContaining({ sidebarPinned: true }),
      ),
    )
  })
})
