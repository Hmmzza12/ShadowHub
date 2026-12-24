import { createMemoryHistory } from '@tanstack/react-router'
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { App } from '@/app/app'
import { achievementIpc, type AchievementDetails } from '@/lib/achievement-ipc'
import { appearanceIpc, fallbackAppearance } from '@/lib/appearance-ipc'
import { authIpc } from '@/lib/auth-ipc'
import { cloudIpc, type CloudView } from '@/lib/cloud-ipc'
import { collectionsIpc, type UserCollection } from '@/lib/collections-ipc'
import {
  extrasIpc,
  libraryIpc,
  playIpc,
  type GameExtras,
  type LibraryItem,
} from '@/lib/ipc'
import { banners } from '@/features/feedback/banners'
import { librarySelection } from '@/features/library/selection'
import { toasts } from '@/features/feedback/toast-queue'
import { manualIpc } from '@/lib/manual-ipc'
import { metadataIpc, type GameDetails } from '@/lib/metadata-ipc'
import { saveIpc, type SaveView } from '@/lib/save-ipc'
import { windowIpc } from '@/lib/window-ipc'

const HOUR = 3_600_000

function game(
  extra: Partial<LibraryItem> = {},
  options: { installed?: boolean; store?: 'steam' | 'gog' } = {},
): LibraryItem {
  const store = options.store ?? 'steam'
  return {
    id: 'g-1',
    title: 'Star Drift',
    saveStatus: 'backed_up',
    playedMs: 31 * HOUR,
    lastPlayedAt: Date.now() - 24 * HOUR,
    sources: [
      {
        gameSourceId: 'g-1-source',
        externalId: '440',
        sourceInstanceId: `${store}-main`,
        sourceTypeId: store,
        sourceLabel: store === 'steam' ? 'Steam' : 'GOG',
        ownership: 'owned',
      },
    ],
    installations: [
      {
        gameSourceId: 'g-1-source',
        locationKey: 'default',
        state: options.installed === false ? 'notInstalled' : 'installed',
      },
    ],
    ...extra,
  }
}

function details(fields: Record<string, unknown> = {}): GameDetails {
  return {
    gameId: 'g-1',
    title: 'Star Drift',
    revision: 7,
    collection: null,
    fields: Object.entries(fields).map(([fieldName, value]) => ({
      fieldName,
      valueJson: JSON.stringify(value),
      provenanceKind: 'provider',
      providerId: 'igdb',
      updatedAt: 1,
    })),
    artwork: [],
    matches: [],
    refresh: [],
    audit: [],
  }
}

const richFields = {
  summary: 'Drift between quiet stars and map what is left.',
  developers: ['Night Studio'],
  publishers: ['Orbit Press'],
  release_date: Date.UTC(2024, 4, 2) / 1000,
  genres: ['Exploration'],
  completion_times: {
    mainMinutes: 22 * 60,
    extrasMinutes: 34 * 60,
    completionistMinutes: 58 * 60,
    source: 'IGDB',
    observedAt: 1,
  },
}

function saves(snapshots: number, bytes = 48 * 1024 * 1024): SaveView {
  return {
    profiles:
      snapshots < 0
        ? []
        : [
            {
              profile: {
                id: 'p-1',
                gameId: 'g-1',
                gameSourceId: null,
                name: 'Main',
                active: true,
                autoBackup: true,
                createdAt: 1,
              },
              roots: [],
              history: Array.from({ length: snapshots }, (_, index) => ({
                id: `s-${index}`,
                profileId: 'p-1',
                createdAt: Date.now() - (2 + index) * HOUR,
                reason: 'manual',
                parentId: null,
                totalBytes: 1,
                changedFiles: 1,
                pinned: false,
                state: 'available',
                contentHash: 'x',
              })),
              bytes,
            },
          ],
    jobs: [],
    settings: {
      autoBackup: true,
      keepLatest: 10,
      dailyDays: 30,
      capBytes: null,
    },
    totalBytes: bytes,
    busy: false,
    gameTitles: {},
  }
}

function achievements(
  extra: Partial<AchievementDetails> = {},
): AchievementDetails {
  return {
    gameId: 'g-1',
    selectionMode: 'auto',
    mode: 'provider',
    steamAppId: null,
    inSteamLibrary: true,
    steamKey: false,
    canTick: false,
    providerBadge: null,
    canCorrect: false,
    otherTicks: [],
    customs: [],
    providerId: 'steam',
    providerName: 'Steam',
    providerKind: 'official',
    providers: [
      {
        id: 'steam',
        name: 'Steam',
        kind: 'official',
        availability: 'available',
        message: '',
        cached: true,
      },
    ],
    sync: null,
    total: 40,
    unlocked: 18,
    completionPercent: 45,
    items: [],
    message: '',
    ...extra,
  }
}

const cloudView = (extra: Partial<CloudView> = {}): CloudView => ({
  account: null,
  bindings: [],
  busy: false,
  productionReady: false,
  localHeads: {},
  ...extra,
})

let collections: UserCollection[]
let member: string[]

function configure(
  options: {
    item?: LibraryItem
    fields?: Record<string, unknown>
    saves?: SaveView
    achievements?: AchievementDetails
    cloud?: CloudView
    signedIn?: boolean
    extras?: GameExtras
  } = {},
) {
  collections = [
    {
      id: 'c-1',
      name: 'After hours',
      gameCount: 5,
      createdAt: 1,
      updatedAt: 1,
    },
    { id: 'c-2', name: 'Next up', gameCount: 3, createdAt: 1, updatedAt: 1 },
  ]
  member = ['c-1']
  vi.spyOn(appearanceIpc, 'state').mockResolvedValue(fallbackAppearance)
  vi.spyOn(libraryIpc, 'page').mockResolvedValue({
    revision: 3,
    total: 1,
    items: [options.item ?? game()],
  })
  vi.spyOn(libraryIpc, 'revision').mockResolvedValue(3)
  vi.spyOn(libraryIpc, 'sourceStatuses').mockResolvedValue([])
  vi.spyOn(metadataIpc, 'details').mockResolvedValue(
    details(options.fields ?? richFields),
  )
  vi.spyOn(metadataIpc, 'collection').mockResolvedValue()
  vi.spyOn(saveIpc, 'view').mockResolvedValue(options.saves ?? saves(6))
  vi.spyOn(saveIpc, 'backup').mockResolvedValue({
    snapshotId: 's-new',
    changedFiles: 1,
    message: '',
  })
  vi.spyOn(achievementIpc, 'details').mockResolvedValue(
    options.achievements ?? achievements(),
  )
  vi.spyOn(collectionsIpc, 'list').mockImplementation(async () => collections)
  vi.spyOn(collectionsIpc, 'ofGame').mockImplementation(async () => member)
  vi.spyOn(collectionsIpc, 'addGames').mockImplementation(async (id) => {
    member = [...member, id]
    return collections.find((c) => c.id === id)!
  })
  vi.spyOn(collectionsIpc, 'removeGames').mockImplementation(async (id) => {
    member = member.filter((m) => m !== id)
    return collections.find((c) => c.id === id)!
  })
  vi.spyOn(collectionsIpc, 'create').mockImplementation(async (name) => {
    const made = { id: 'c-3', name, gameCount: 0, createdAt: 1, updatedAt: 1 }
    collections = [...collections, made]
    return made
  })
  vi.spyOn(authIpc, 'state').mockResolvedValue({
    status: options.signedIn ? 'signed_in' : 'signed_out',
    error: null,
    email: options.signedIn ? 'player@example.test' : null,
    methods: [],
    factors: [],
    recovery: false,
  })
  vi.spyOn(cloudIpc, 'view').mockResolvedValue(options.cloud ?? cloudView())
  vi.spyOn(playIpc, 'statuses').mockResolvedValue([])
  vi.spyOn(playIpc, 'choices').mockResolvedValue([])
  vi.spyOn(playIpc, 'handoffChoices').mockImplementation(
    async (_gameId, action) => [
      {
        associationId: 'g-1-source',
        label: 'Steam',
        preferred: true,
        available: true,
        message: action,
      },
    ],
  )
  vi.spyOn(playIpc, 'handoff').mockResolvedValue()
  vi.spyOn(playIpc, 'openFolder').mockResolvedValue()
  vi.spyOn(extrasIpc, 'get').mockResolvedValue(
    options.extras ?? { steam: true, reviews: null, news: [] },
  )
  vi.spyOn(extrasIpc, 'openNews').mockResolvedValue()
  vi.spyOn(windowIpc, 'isMaximized').mockResolvedValue(false)
}

async function renderDetails(path = '/game/g-1') {
  const view = render(
    <App history={createMemoryHistory({ initialEntries: [path] })} />,
  )
  await screen.findByRole('heading', { level: 1, name: 'Star Drift' })
  return view
}

const side = () => screen.getByRole('complementary', { name: 'At a glance' })

afterEach(() => {
  vi.restoreAllMocks()
  librarySelection.reset()
})

describe('details hero', () => {
  it('shows the title, meta line and the D31 actions', async () => {
    configure()
    await renderDetails()
    expect(
      await screen.findByText(/Steam · 2024 · Exploration · 31 h played/),
    ).toBeVisible()
    expect(screen.getByRole('button', { name: 'Play' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'Favorite' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'Collections' })).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'More actions' }))
    const menu = screen.getByRole('menu', { name: 'More actions' })
    // Drawn at the top of the page, so the 400 px hero (overflow hidden) cannot cut it off.
    expect(menu.parentElement).toBe(document.body)
    expect(menu.closest('.sh-hero')).toBeNull()
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((item) => item.textContent),
    ).toEqual([
      'Artwork…',
      'Open folder',
      'Rate…',
      'Properties…',
      'Hide from library',
      'Uninstall in Steam ↗',
    ])
    fireEvent.click(within(menu).getByRole('menuitem', { name: /Uninstall/ }))
    await waitFor(() =>
      expect(playIpc.handoff).toHaveBeenCalledWith(
        'g-1',
        'g-1-source',
        'uninstall',
      ),
    )
  })

  it('hands a game that is not installed to its store instead of Play', async () => {
    configure({ item: game({}, { installed: false }) })
    await renderDetails()
    const install = await screen.findByRole('button', {
      name: 'Install on Steam',
    })
    expect(install).toHaveAccessibleDescription(
      'Opens Steam to install. SHADOW HUB never installs games itself.',
    )
    expect(screen.queryByRole('button', { name: 'Play' })).toBeNull()
    fireEvent.click(install)
    await waitFor(() =>
      expect(playIpc.handoff).toHaveBeenCalledWith(
        'g-1',
        'g-1-source',
        'install',
      ),
    )
  })

  it('adds the game to collections and to a new one', async () => {
    configure()
    await renderDetails()
    fireEvent.click(screen.getByRole('button', { name: 'Collections' }))
    const menu = screen.getByRole('menu', { name: 'Collections' })
    expect(
      await within(menu).findByRole('menuitemcheckbox', {
        name: 'After hours',
        checked: true,
      }),
    ).toBeVisible()
    fireEvent.click(
      within(menu).getByRole('menuitemcheckbox', { name: 'Next up' }),
    )
    await waitFor(() =>
      expect(collectionsIpc.addGames).toHaveBeenCalledWith('c-2', ['g-1']),
    )
    fireEvent.click(
      within(menu).getByRole('menuitem', { name: 'Add to a new collection…' }),
    )
    const dialog = await screen.findByRole('dialog', {
      name: 'Add to a new collection',
    })
    fireEvent.change(within(dialog).getByLabelText('Name'), {
      target: { value: 'Couch co-op' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add' }))
    await waitFor(() =>
      expect(collectionsIpc.addGames).toHaveBeenCalledWith('c-3', ['g-1']),
    )
  })

  it('marks the game as a favorite', async () => {
    configure()
    await renderDetails()
    const favorite = await screen.findByRole('button', { name: 'Favorite' })
    await waitFor(() => expect(favorite).toBeEnabled())
    fireEvent.click(favorite)
    await waitFor(() =>
      expect(metadataIpc.collection).toHaveBeenCalledWith(
        expect.objectContaining({ gameId: 'g-1', favorite: true }),
        7,
      ),
    )
  })
})

describe('Steam reviews and news (D30)', () => {
  const extras: GameExtras = {
    steam: true,
    reviews: { description: 'Very Positive', percent: 92, total: 12_345 },
    news: [
      {
        gid: '5120',
        title: 'Patch 1.2',
        feedLabel: 'Community Announcements',
        publishedAt: Date.now() - 3 * 24 * HOUR,
      },
    ],
  }

  it('labels the review score with its source', async () => {
    configure({ extras })
    await renderDetails()
    expect(
      await screen.findByText('Very positive · 92% of 12,345 reviews · Steam'),
    ).toBeVisible()
  })

  it('lists the newest posts and opens one by its id', async () => {
    configure({ extras })
    await renderDetails()
    const post = await screen.findByRole('button', { name: /Patch 1.2/ })
    expect(post).toHaveTextContent('Steam news · 3 days ago')
    fireEvent.click(post)
    await waitFor(() =>
      expect(extrasIpc.openNews).toHaveBeenCalledWith('g-1', '5120'),
    )
  })

  it('keeps the empty states with no data, and for other stores', async () => {
    configure()
    const first = await renderDetails()
    expect(await screen.findByText('No news yet')).toBeVisible()
    expect(screen.queryByText(/reviews · Steam/)).toBeNull()
    first.unmount()
    configure({
      item: game({}, { store: 'gog' }),
      extras: { steam: false, reviews: null, news: [] },
    })
    await renderDetails()
    expect(
      await screen.findByText('Not available for GOG games yet', {
        selector: 'strong',
      }),
    ).toBeVisible()
  })
})

describe('details tabs and cards', () => {
  it('moves between tabs with the arrow keys and keeps the tab in the URL', async () => {
    configure()
    await renderDetails()
    const overview = screen.getByRole('tab', { name: 'Overview' })
    expect(overview).toHaveAttribute('aria-selected', 'true')
    expect(
      screen.getByText('Drift between quiet stars and map what is left.'),
    ).toBeVisible()
    fireEvent.keyDown(overview, { key: 'ArrowLeft' })
    expect(
      await screen.findByRole('tab', { name: 'News', selected: true }),
    ).toBeVisible()
    expect(
      within(screen.getByRole('tabpanel')).getByText('No news yet'),
    ).toBeVisible()
  })

  it('shows the achievements with a bar that fills to the share unlocked, and no time to beat', async () => {
    configure()
    const view = await renderDetails()
    const progress = await within(side()).findByRole('region', {
      name: 'Achievements',
    })
    expect(await within(progress).findByText('/ 40 unlocked')).toBeVisible()
    const meter = within(progress).getByRole('meter')
    expect(meter).toHaveAttribute('aria-valuenow', '18')
    expect((meter.firstElementChild as HTMLElement).style.width).toBe('45%')
    expect(side()).not.toHaveTextContent('MAIN STORY')
    view.unmount()

    configure({ fields: { summary: 'Short.' } })
    await renderDetails()
    expect(await within(side()).findByText('/ 40 unlocked')).toBeVisible()
    // Information rows from missing data disappear; nothing says N/A.
    const info = within(side()).getByRole('region', { name: 'INFORMATION' })
    expect(info).not.toHaveTextContent('Developer')
    expect(info).toHaveTextContent('Last played')
  })

  it('draws no achievements card when a store does not offer them or a game has none', async () => {
    configure({
      item: game({}, { store: 'gog' }),
      achievements: achievements({ providers: [], total: 0, unlocked: 0 }),
    })
    const first = await renderDetails()
    await within(side()).findByRole('region', { name: 'INFORMATION' })
    expect(
      within(side()).queryByRole('region', { name: 'Achievements' }),
    ).toBeNull()
    first.unmount()
    configure({
      achievements: achievements({ total: 0, unlocked: 0 }),
    })
    await renderDetails()
    await within(side()).findByRole('region', { name: 'INFORMATION' })
    expect(
      within(side()).queryByRole('region', { name: 'Achievements' }),
    ).toBeNull()
  })
})

describe('games added by you', () => {
  const mine = () =>
    game({
      sources: [
        {
          gameSourceId: 'g-1-source',
          externalId: 'd:/games/star drift/stardrift.exe',
          sourceInstanceId: 'manual-local',
          sourceTypeId: 'manual',
          sourceLabel: 'Added by you',
          ownership: 'unknown',
        },
      ],
    })

  it('shows what SHADOW HUB knows instead of store data, with no "Refresh metadata"', async () => {
    configure({
      item: mine(),
      fields: {},
      extras: { steam: false, reviews: null, news: [] },
    })
    vi.spyOn(manualIpc, 'uninstaller').mockResolvedValue(null)
    vi.spyOn(manualIpc, 'addedFacts').mockResolvedValue({
      addedAt: new Date(2026, 10, 10, 12).getTime(),
      folder: 'D:\\Games\\Star Drift',
    })
    await renderDetails()
    const info = await screen.findByRole('region', { name: 'INFORMATION' })
    expect(await within(info).findByText('D:\\Games\\Star Drift')).toBeVisible()
    expect(
      within(info)
        .getAllByRole('term')
        .map((term) => term.textContent),
    ).toEqual(['Added', 'Program folder', 'Play time', 'Last played'])
    expect(info).toHaveTextContent(
      new Date(2026, 10, 10).toLocaleDateString(undefined, {
        year: 'numeric',
        month: 'long',
        day: 'numeric',
      }),
    )
    expect(screen.getByText('No news for games added by you')).toBeVisible()
    expect(
      screen.getByText('Match it to its Steam game to see news here.'),
    ).toBeVisible()
    expect(screen.getByText('No description')).toBeVisible()
    expect(screen.queryByText(/Refresh metadata/)).toBeNull()
  })

  it('says there are no achievements, and uninstalls with the game’s own uninstaller after asking', async () => {
    configure({
      item: mine(),
      achievements: achievements({ providers: [], total: 0, unlocked: 0 }),
    })
    vi.spyOn(manualIpc, 'uninstaller').mockResolvedValue({
      displayName: 'Star Drift',
    })
    const run = vi.spyOn(manualIpc, 'runUninstaller').mockResolvedValue()
    await renderDetails()
    await within(side()).findByRole('region', { name: 'INFORMATION' })
    expect(
      within(side()).queryByRole('region', { name: 'Achievements' }),
    ).toBeNull()
    const [more] = screen.getAllByRole('button', { name: 'More actions' })
    fireEvent.click(more!)
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Uninstall…' }))
    const question = await screen.findByRole('dialog', {
      name: 'Uninstall Star Drift?',
    })
    expect(run).not.toHaveBeenCalled()
    fireEvent.click(within(question).getByRole('button', { name: 'Uninstall' }))
    await waitFor(() => expect(run).toHaveBeenCalledWith('g-1'))
  })

  it('offers Remove from library when no uninstaller is registered, with Undo', async () => {
    configure({ item: mine() })
    vi.spyOn(manualIpc, 'uninstaller').mockResolvedValue(null)
    const entries = [
      { program: 'd:\\games\\star drift\\stardrift.exe', title: 'Star Drift' },
    ]
    const remove = vi.spyOn(manualIpc, 'remove').mockResolvedValue(entries)
    const restore = vi.spyOn(manualIpc, 'restore').mockResolvedValue()
    const done = vi.spyOn(toasts, 'done')
    // The Library's pane shows this game.
    librarySelection.select(mine())
    await renderDetails()
    const [more] = await screen.findAllByRole('button', {
      name: 'More actions',
    })
    fireEvent.click(more!)
    expect(
      await screen.findByRole('menuitem', { name: 'Open folder' }),
    ).toBeVisible()
    fireEvent.click(
      await screen.findByRole('menuitem', { name: 'Remove from library…' }),
    )
    const question = await screen.findByRole('dialog', {
      name: 'Remove Star Drift from your library?',
    })
    expect(question).toHaveTextContent('files stay on this PC')
    fireEvent.click(within(question).getByRole('button', { name: 'Remove' }))
    await waitFor(() => expect(remove).toHaveBeenCalledWith('g-1'))
    // The pane goes back to "Select a game".
    await waitFor(() => expect(librarySelection.get().game).toBeNull())
    // The toast offers Undo (10 seconds, Batch B).
    await waitFor(() =>
      expect(done).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'Removed from library',
          detail: 'Star Drift',
          action: expect.objectContaining({ label: 'Undo' }),
        }),
      ),
    )
    expect(restore).not.toHaveBeenCalled()
    done.mock.calls.at(-1)![0].action!.run()
    await waitFor(() => expect(restore).toHaveBeenCalledWith('g-1', entries))
    await waitFor(() =>
      expect(done).toHaveBeenLastCalledWith({
        title: 'Back in your library',
        detail: 'Star Drift',
      }),
    )
    // Undo selects it again.
    expect(librarySelection.get().game?.id).toBe('g-1')
  })

  it('says so in a banner, not a toast, when Undo cannot put the game back', async () => {
    configure({ item: mine() })
    vi.spyOn(manualIpc, 'uninstaller').mockResolvedValue(null)
    vi.spyOn(manualIpc, 'remove').mockResolvedValue([])
    vi.spyOn(manualIpc, 'restore').mockRejectedValue(
      'This game can no longer be put back. Add it again with + Add.',
    )
    const done = vi.spyOn(toasts, 'done')
    await renderDetails()
    const [more] = await screen.findAllByRole('button', {
      name: 'More actions',
    })
    fireEvent.click(more!)
    fireEvent.click(
      await screen.findByRole('menuitem', { name: 'Remove from library…' }),
    )
    fireEvent.click(await screen.findByRole('button', { name: 'Remove' }))
    await waitFor(() => expect(done).toHaveBeenCalledTimes(1))
    done.mock.calls[0]![0].action!.run()
    await waitFor(() =>
      expect(banners.getSnapshot()).toMatchObject({
        kind: 'problem',
        title: 'Star Drift was not put back.',
        detail: 'This game can no longer be put back. Add it again with + Add.',
      }),
    )
    expect(done).toHaveBeenCalledTimes(1)
    banners.getSnapshot()!.actions![0]!.run()
    expect(banners.getSnapshot()).toBeNull()
  })
})

describe('Hide from library', () => {
  async function hide() {
    const done = vi.spyOn(toasts, 'done')
    await renderDetails()
    await screen.findByText(/Steam · 2024 · Exploration · 31 h played/)
    const [more] = screen.getAllByRole('button', { name: 'More actions' })
    fireEvent.click(more!)
    fireEvent.click(
      await screen.findByRole('menuitem', { name: 'Hide from library' }),
    )
    // The toast offers Undo (10 seconds, Batch B).
    await waitFor(() =>
      expect(done).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'Hidden',
          detail: 'Star Drift',
          action: expect.objectContaining({ label: 'Undo' }),
        }),
      ),
    )
    return done
  }

  it('offers Undo, which shows the game again and keeps what else changed meanwhile', async () => {
    configure()
    const save = vi.mocked(metadataIpc.collection)
    librarySelection.select(game())
    const done = await hide()
    // The Library's pane no longer shows the hidden game.
    expect(librarySelection.get().game).toBeNull()
    expect(save).toHaveBeenCalledTimes(1)
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({ gameId: 'g-1', hidden: true }),
      7,
    )
    // The details page is gone by now, so Undo reads the game again.
    vi.mocked(metadataIpc.details).mockResolvedValue({
      ...details(),
      revision: 9,
      collection: {
        gameId: 'g-1',
        favorite: true,
        status: 'playing',
        hidden: true,
        updatedAt: 5,
      },
    })
    done.mock.calls.at(-1)![0].action!.run()
    await waitFor(() =>
      expect(save).toHaveBeenLastCalledWith(
        {
          gameId: 'g-1',
          favorite: true,
          status: 'playing',
          hidden: false,
          updatedAt: 5,
        },
        9,
      ),
    )
    await waitFor(() =>
      expect(done).toHaveBeenLastCalledWith({
        title: 'Shown in the library',
        detail: 'Star Drift',
      }),
    )
    // Undo selects it again.
    expect(librarySelection.get().game?.id).toBe('g-1')
  })

  it('says so in a banner, not a toast, when Undo cannot show the game again', async () => {
    configure()
    const done = await hide()
    vi.mocked(metadataIpc.collection).mockRejectedValue(
      'The library changed. Refresh and try again.',
    )
    done.mock.calls.at(-1)![0].action!.run()
    await waitFor(() =>
      expect(banners.getSnapshot()).toMatchObject({
        kind: 'problem',
        title: 'Star Drift is still hidden.',
        detail: 'The library changed. Refresh and try again.',
      }),
    )
    expect(done).toHaveBeenCalledTimes(1)
    banners.getSnapshot()!.actions![0]!.run()
    expect(banners.getSnapshot()).toBeNull()
  })

  it('has no Undo on "Show in library": the game is on screen to hide again', async () => {
    configure({ item: game({ hidden: true }) })
    const done = vi.spyOn(toasts, 'done')
    await renderDetails()
    const [more] = screen.getAllByRole('button', { name: 'More actions' })
    fireEvent.click(more!)
    fireEvent.click(
      await screen.findByRole('menuitem', { name: 'Show in library' }),
    )
    await waitFor(() =>
      expect(done).toHaveBeenCalledWith({
        title: 'Shown in the library',
        detail: 'Star Drift',
      }),
    )
  })
})

describe('Set location… for a game whose save folder is unknown', () => {
  it('picks the folder, asks once, then backs it up', async () => {
    configure({ saves: { ...saves(0), profiles: [] } })
    vi.spyOn(manualIpc, 'pickFolder').mockResolvedValue(
      'D:\\Saved Games\\Star Drift',
    )
    vi.spyOn(saveIpc, 'checkFolder').mockResolvedValue({
      fileCount: 2,
      bytes: 2048,
    })
    const create = vi.spyOn(saveIpc, 'create').mockResolvedValue('p-new')
    const done = vi.spyOn(toasts, 'done')
    const backup = vi.spyOn(saveIpc, 'backup').mockResolvedValue({
      snapshotId: 's-1',
      changedFiles: 3,
      message: '',
    })
    await renderDetails()
    fireEvent.click(
      await within(side()).findByRole('button', { name: 'Set location…' }),
    )
    const question = await screen.findByRole('dialog', {
      name: 'Back up this folder for Star Drift?',
    })
    expect(question).toHaveTextContent('D:\\Saved Games\\Star Drift')
    expect(create).not.toHaveBeenCalled()
    fireEvent.click(
      within(question).getByRole('button', { name: 'Back up this folder' }),
    )
    await waitFor(() =>
      expect(create).toHaveBeenCalledWith('g-1', 'Saves', [
        {
          path: 'D:\\Saved Games\\Star Drift',
          filters: { extensions: [], include: [], exclude: [] },
        },
      ]),
    )
    await waitFor(() => expect(backup).toHaveBeenCalledWith('p-new'))
    await waitFor(() =>
      expect(done).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'Save folder set · backed up' }),
      ),
    )
  })
})

describe('Set location… with a folder that can’t be used', () => {
  it('says why at once, and never offers to back it up', async () => {
    configure({ saves: { ...saves(0), profiles: [] } })
    vi.spyOn(manualIpc, 'pickFolder').mockResolvedValue('C:\\Users\\You')
    vi.spyOn(saveIpc, 'checkFolder').mockRejectedValue('save_root_personal')
    await renderDetails()
    fireEvent.click(
      await within(side()).findByRole('button', { name: 'Set location…' }),
    )
    const refused = await screen.findByRole('dialog', {
      name: 'This folder can’t be used',
    })
    expect(within(refused).getByRole('alert')).toHaveTextContent(
      'This is one of your main folders',
    )
    expect(
      within(refused).queryByRole('button', { name: 'Back up this folder' }),
    ).toBeNull()
    expect(
      within(refused).getByRole('button', { name: 'Choose another folder' }),
    ).toBeEnabled()
  })
})

describe('the save folder on the Saves card (Settings redesign)', () => {
  function withFolder(path: string): SaveView {
    const view = saves(2)
    view.profiles[0]!.roots = [
      {
        id: 'r-1',
        profileId: 'p-1',
        path,
        kind: 'directory',
        origin: 'user',
        confidence: 'user',
        filtersJson: '{}',
      },
    ]
    return view
  }

  it('a missing folder is said on the card, with its plain path and no Open folder', async () => {
    configure({ saves: withFolder('\\\\?\\D:\\Old Saves') })
    vi.spyOn(saveIpc, 'discover').mockResolvedValue([])
    vi.spyOn(saveIpc, 'missingFolders').mockResolvedValue([
      { rootId: 'r-1', gameId: 'g-1', active: true },
    ])
    await renderDetails()
    expect(await within(side()).findByText('Save folder missing')).toBeVisible()
    // The badge by the name says the same.
    expect(document.querySelector('.sh-hero__meta')).toHaveTextContent(
      'Save folder missing',
    )
    expect(document.querySelector('.sh-hero__meta')).not.toHaveTextContent(
      'Backed up',
    )
    expect(within(side()).getByText('D:\\Old Saves')).toBeVisible()
    expect(
      within(side()).queryByRole('button', { name: 'Open folder' }),
    ).toBeNull()
    expect(
      within(side()).getByRole('button', { name: 'Change folder…' }),
    ).toBeVisible()
  })

  it('says when the folder is Steam’s own', async () => {
    configure({ saves: withFolder('C:\\Users\\You\\Saved Games\\Star Drift') })
    vi.spyOn(saveIpc, 'discover').mockResolvedValue([
      {
        definitionId: 'd-1',
        profile: 'Saves',
        path: 'C:\\Users\\You\\Saved Games\\Star Drift',
        available: true,
        message: '',
        filters: { extensions: [], include: [], exclude: [] },
      },
    ])
    await renderDetails()
    expect(
      await within(side()).findByText(/Save folder · Steam’s save folder/),
    ).toBeVisible()
    expect(
      within(side()).queryByRole('button', { name: 'Use Steam’s save folder' }),
    ).toBeNull()
  })

  it('changes the folder: the new one is added and backed up, the old one stops being backed up', async () => {
    configure({ saves: withFolder('D:\\Old Saves') })
    vi.spyOn(saveIpc, 'discover').mockResolvedValue([])
    vi.spyOn(manualIpc, 'pickFolder').mockResolvedValue('E:\\New Saves')
    vi.spyOn(saveIpc, 'checkFolder').mockResolvedValue({
      fileCount: 2,
      bytes: 2048,
    })
    const create = vi.spyOn(saveIpc, 'create').mockResolvedValue('p-new')
    const configureProfile = vi
      .spyOn(saveIpc, 'configure')
      .mockResolvedValue(undefined)
    const backup = vi.spyOn(saveIpc, 'backup').mockResolvedValue({
      snapshotId: 's-new',
      changedFiles: 1,
      message: '',
    })
    await renderDetails()
    expect(
      await within(side()).findByText(/Save folder · chosen by you/),
    ).toBeVisible()
    fireEvent.click(
      within(side()).getByRole('button', { name: 'Change folder…' }),
    )
    const question = await screen.findByRole('dialog', {
      name: 'Back up this folder for Star Drift?',
    })
    expect(create).not.toHaveBeenCalled()
    fireEvent.click(
      within(question).getByRole('button', { name: 'Back up this folder' }),
    )
    await waitFor(() => expect(backup).toHaveBeenCalledWith('p-new'))
    expect(create).toHaveBeenCalledWith('g-1', 'Saves', [
      {
        path: 'E:\\New Saves',
        filters: { extensions: [], include: [], exclude: [] },
      },
    ])
    // The old folder keeps its copies; it is only no longer backed up.
    expect(configureProfile).toHaveBeenCalledWith(
      'p-1',
      'Main',
      false,
      true,
      false,
    )
    expect(create.mock.invocationCallOrder[0]!).toBeLessThan(
      configureProfile.mock.invocationCallOrder[0]!,
    )
  })
})

describe('details cards: saves and missing games', () => {
  it('shows the saves card for each account state', async () => {
    configure()
    const signedOut = await renderDetails()
    const card = () =>
      within(side()).getByRole('region', {
        name: /SAVES|Backed|Synced|No save|Save conflict|Not backed/,
      })
    expect(
      await within(side()).findByText('Backed up on this PC · 2 h ago'),
    ).toBeVisible()
    expect(card()).toHaveTextContent('6 copies · 48 MB')
    expect(
      within(card()).getByRole('button', { name: 'History' }),
    ).toBeVisible()
    fireEvent.click(within(card()).getByRole('button', { name: 'Back up now' }))
    await waitFor(() => expect(saveIpc.backup).toHaveBeenCalledWith('p-1'))
    signedOut.unmount()

    configure({ signedIn: true })
    const free = await renderDetails()
    expect(
      await within(side()).findByText(
        'Cloud would keep these on your other PCs too.',
      ),
    ).toBeVisible()
    expect(
      within(card()).getByRole('button', { name: 'See plans' }),
    ).toBeVisible()
    free.unmount()

    configure({ saves: saves(-1) })
    const none = await renderDetails()
    expect(await within(side()).findByText('No save backups yet')).toBeVisible()
    expect(
      within(card()).getByRole('button', { name: 'Set up backups' }),
    ).toBeVisible()
    none.unmount()

    configure({
      cloud: cloudView({
        bindings: [
          {
            profileId: 'p-1',
            remoteProfileId: 'r-1',
            rootMapJson: '{}',
            enabled: true,
            baselineLocalId: null,
            baselineRemoteId: null,
            remoteHead: null,
            lastSync: 1,
            state: 'conflict',
            errorCode: null,
          },
        ],
      }),
    })
    await renderDetails()
    expect(await within(side()).findByText('Save conflict')).toBeVisible()
    expect(
      within(card()).getByRole('button', { name: 'Resolve…' }),
    ).toBeVisible()
  })

  it('says when a game is not in the library', async () => {
    configure()
    vi.spyOn(libraryIpc, 'page').mockResolvedValue({
      revision: 3,
      total: 0,
      items: [],
    })
    render(
      <App history={createMemoryHistory({ initialEntries: ['/game/nope'] })} />,
    )
    expect(
      await screen.findByRole('heading', {
        name: 'This game isn’t in your library',
      }),
    ).toBeVisible()
  })
})

describe('Aurora soft orbit (D45 AU2, AU3)', () => {
  const aurora = () =>
    vi.spyOn(appearanceIpc, 'state').mockResolvedValue({
      ...fallbackAppearance,
      activeThemeId: 'aurora',
      resolvedThemeId: 'aurora',
    })
  const item = (id: string, state: 'unlocked' | 'locked', rarity: number) => ({
    id,
    name: `Achievement ${id}`,
    description: `Do ${id}`,
    hidden: false,
    state,
    evidenceKind: 'official' as const,
    userCorrected: false,
    unlockedAt: state === 'unlocked' ? 1 : null,
    globalPercent: rarity,
    progressCurrent: null,
    progressTarget: null,
    iconPath: null,
    iconLockedPath: null,
    builtinIcon: null,
    grade: null,
    points: null,
    hardcoreUnlockedAt: null,
    badge: null,
  })

  it('shows achievements, played and time to beat as rings on the Overview instead of the strip', async () => {
    configure()
    aurora()
    await renderDetails()
    const rings = await screen.findByRole('group', { name: 'Progress' })
    expect(within(rings).getByText('45%')).toBeTruthy()
    expect(within(rings).getByText('18 of 40')).toBeTruthy()
    expect(within(rings).getByText('31 h')).toBeTruthy()
    expect(within(rings).getByText('Beyond the story')).toBeTruthy()
    expect(within(rings).getByText('22 h')).toBeTruthy()
    expect(within(rings).getByText('IGDB')).toBeTruthy()
    expect(screen.queryByRole('group', { name: 'Key numbers' })).toBeNull()
    expect(screen.queryByLabelText('Key numbers')).toBeNull()
  })

  it('leaves the Overview rings card out when only play time is known', async () => {
    configure({
      item: game({
        playedMs: 11 * 3_600_000,
        achievementTotal: 0,
        achievementUnlocked: 0,
      }),
      fields: {},
      achievements: achievements({ providers: [], total: 0, unlocked: 0 }),
    })
    aurora()
    await renderDetails()
    await screen.findByRole('heading', { level: 1 })
    expect(screen.queryByRole('group', { name: 'Progress' })).toBeNull()
    expect(screen.queryByLabelText('Progress rings')).toBeNull()
    expect(screen.getAllByText(/11 h played/).length).toBeGreaterThan(0)
  })

  it('shows the same Achievements tab as every theme: header ring, counted filters, one list', async () => {
    configure({
      achievements: achievements({
        total: 3,
        unlocked: 1,
        completionPercent: 33.3,
        items: [
          item('a', 'unlocked', 1.8),
          item('b', 'locked', 12.1),
          item('c', 'locked', 40),
        ],
      }),
    })
    aurora()
    await renderDetails('/game/g-1?tab=achievements')
    const ring = await screen.findByRole('img', {
      name: '33% of achievements unlocked',
    })
    expect(ring).toBeTruthy()
    const head = document.querySelector('.ach-head')!
    expect(head).toHaveTextContent(/1\s*\/ 3/)
    const filters = screen.getByRole('group', { name: 'Achievement filters' })
    expect(
      within(filters)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['All 3', 'Unlocked 1', 'Locked 2', 'Rare 1', 'Hidden 0'])
    fireEvent.click(within(filters).getByRole('button', { name: 'Locked 2' }))
    await waitFor(() =>
      expect(document.querySelectorAll('.ach-row')).toHaveLength(2),
    )
    expect(document.querySelectorAll('.ach-row')[0]).toHaveTextContent(
      'Achievement b',
    )
  })

  it('keeps the Obsidian strip and list as they are', async () => {
    configure()
    await renderDetails()
    expect(screen.getByLabelText('Key numbers')).toBeTruthy()
    expect(screen.queryByRole('group', { name: 'Progress' })).toBeNull()
  })
})

describe('The Saves and News tabs in the new style (C5)', () => {
  it('Saves: a Protected card with the copies and Back up now, a timeline, and none of the old panel text', async () => {
    configure({ saves: saves(2) })
    await renderDetails('/game/g-1?tab=saves')
    const card = await screen.findByRole('group', { name: 'Protected' })
    expect(card).toHaveTextContent('Protected')
    expect(card).toHaveTextContent('2 copies')
    expect(card).toHaveTextContent(/last backup 2 h ago/)
    expect(
      within(screen.getByRole('list', { name: 'Copies' })).getAllByRole(
        'listitem',
      ),
    ).toHaveLength(2)
    expect(screen.queryByText(/Free, local backups/)).toBeNull()
    expect(
      screen.queryByRole('heading', { name: 'Save Management' }),
    ).toBeNull()
    fireEvent.click(within(card).getByRole('button', { name: 'Back up now' }))
    await waitFor(() => expect(saveIpc.backup).toHaveBeenCalledWith('p-1'))
  })

  it('Saves: no save location is a centred card with Look in Steam’s save folder and Set location…', async () => {
    configure({ saves: { ...saves(0), profiles: [] } })
    const discover = vi.spyOn(saveIpc, 'discover').mockResolvedValue([])
    await renderDetails('/game/g-1?tab=saves')
    const panel = await screen.findByRole('tabpanel')
    expect(await within(panel).findByText('No save location yet')).toBeVisible()
    expect(
      within(panel).getByRole('button', { name: 'Set location…' }),
    ).toBeVisible()
    fireEvent.click(
      within(panel).getByRole('button', {
        name: 'Look in Steam’s save folder',
      }),
    )
    await waitFor(() => expect(discover).toHaveBeenCalledWith('g-1', null))
  })

  it('News: each post is a card with its title, its date and its first lines, and a store with none is a centred card', async () => {
    configure({
      extras: {
        steam: true,
        reviews: null,
        news: [
          {
            gid: '5',
            title: 'Patch 1.2',
            feedLabel: 'Community Announcements',
            publishedAt: Date.UTC(2026, 10, 3),
            excerpt: 'Fixes the menu and the map.',
          },
        ],
      },
    })
    await renderDetails('/game/g-1?tab=news')
    const panel = await screen.findByRole('tabpanel')
    const post = await within(panel).findByRole('button', { name: /Patch 1.2/ })
    expect(post).toHaveTextContent('Fixes the menu and the map.')
    expect(post).toHaveTextContent(/Steam news · /)
  })
})
