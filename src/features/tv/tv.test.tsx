import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory } from '@tanstack/react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '@/app/app'
import { ControllerContext } from '@/features/controller/controller-context'
import { emitAction, type Pad } from '@/features/controller/input'
import {
  buttonName,
  padFamily,
  padModel,
  padName,
} from '@/features/controller/pad-info'
import { setMotionConditions } from '@/features/motion/motion'
import { appearanceIpc, fallbackAppearance } from '@/lib/appearance-ipc'
import {
  couchIpc,
  defaultCouchSettings,
  type CouchSettings,
} from '@/lib/couch-ipc'
import { achievementIpc } from '@/lib/achievement-ipc'
import { cloudIpc } from '@/lib/cloud-ipc'
import { collectionsIpc } from '@/lib/collections-ipc'
import { libraryIpc, playIpc, type LibraryItem } from '@/lib/ipc'
import { saveIpc, type SaveSnapshot, type SaveView } from '@/lib/save-ipc'
import { metadataIpc } from '@/lib/metadata-ipc'
import { profileIpc, type ProfileView } from '@/lib/profile-ipc'
import { storeIpc } from '@/lib/store-ipc'
import { defaultUiPreferences, uiIpc } from '@/lib/ui-ipc'
import { windowIpc } from '@/lib/window-ipc'
import { configureRumble, pulse } from './rumble'
import { jumpIndex } from './tv-data'
import { tvFocus } from './tv-focus'
import { TvHints } from './tv-hints'
import { warmCovers } from '@/features/library/cover-cache'

// D75: the real warm-up runs; this only lets a test see what it was asked to warm.
vi.mock('@/features/library/cover-cache', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/features/library/cover-cache')>()
  return { ...actual, warmCovers: vi.fn(actual.warmCovers) }
})

function game(index: number, extra: Partial<LibraryItem> = {}): LibraryItem {
  return {
    id: `game-${index}`,
    title: `${String.fromCharCode(65 + (index % 26))} Game ${index}`,
    saveStatus: 'backed_up',
    playedMs: 3 * 3_600_000,
    sources: [
      {
        gameSourceId: `s-${index}`,
        externalId: String(index),
        sourceInstanceId: 'steam-main',
        sourceTypeId: 'steam',
        sourceLabel: 'Steam',
        ownership: 'owned',
      },
    ],
    installations: [
      { gameSourceId: `s-${index}`, locationKey: 'pc', state: 'installed' },
    ],
    ...extra,
  }
}

let settings: CouchSettings

function configure(
  options: {
    theme?: string
    settings?: Partial<CouchSettings>
    total?: number
  } = {},
) {
  // The screens under test are the ones with text tabs; the centred icon bar (the default) is chosen where it is tested.
  settings = { ...defaultCouchSettings, tvTopBar: 'tabs', ...options.settings }
  vi.spyOn(appearanceIpc, 'state').mockResolvedValue({
    ...fallbackAppearance,
    activeThemeId: options.theme ?? 'obsidian',
    resolvedThemeId: options.theme ?? 'obsidian',
  })
  vi.spyOn(couchIpc, 'state').mockImplementation(async () => ({
    preferences: settings,
    fullscreen: false,
  }))
  vi.spyOn(couchIpc, 'save').mockImplementation(async (next) => {
    settings = next
    return next
  })
  vi.spyOn(couchIpc, 'fullscreen').mockImplementation(async (value) => value)
  vi.spyOn(libraryIpc, 'revision').mockResolvedValue(1)
  vi.spyOn(libraryIpc, 'sourceStatuses').mockResolvedValue([])
  vi.spyOn(libraryIpc, 'counts').mockResolvedValue({
    all: options.total ?? 5000,
    recent: 12,
    favorites: 3,
    installed: 96,
    wanted: 0,
    backlog: 0,
    playing: 0,
    completed: 4,
    sources: [],
  })
  vi.spyOn(libraryIpc, 'page').mockImplementation(
    async (offset, limit, filter) => {
      const total = filter?.startsWith('game:') ? 1 : (options.total ?? 5000)
      const count = Math.max(0, Math.min(limit, total - offset))
      return {
        revision: 1,
        total,
        unfilteredTotal: total,
        installedTotal: total,
        items: Array.from({ length: count }, (_, i) => game(offset + i)),
      }
    },
  )
  vi.spyOn(metadataIpc, 'details').mockResolvedValue({
    gameId: 'game-0',
    title: 'A Game 0',
    revision: 1,
    collection: null,
    fields: [],
    artwork: [],
    matches: [],
    refresh: [],
    audit: [],
  })
  vi.spyOn(playIpc, 'statuses').mockResolvedValue([])
  vi.spyOn(playIpc, 'choices').mockResolvedValue([])
  vi.spyOn(windowIpc, 'power').mockResolvedValue()
  vi.spyOn(windowIpc, 'close').mockResolvedValue()
  // One game, backed up and its folder there: the saves badge says "Saves safe".
  vi.spyOn(saveIpc, 'view').mockResolvedValue(
    saveView([snapshot('s1', Date.now() - 3_600_000)]),
  )
  vi.spyOn(saveIpc, 'missingFolders').mockResolvedValue([])
}

function open(path = '/tv') {
  return render(
    <App history={createMemoryHistory({ initialEntries: [path] })} />,
  )
}

beforeEach(() => vi.restoreAllMocks())
afterEach(() => vi.useRealTimers())

describe('TV shell', () => {
  it('opens old Couch mode links in Shadow Mode, with tabs, clock and the saves badge', async () => {
    configure()
    open('/couch')
    const nav = await screen.findByRole('navigation', { name: 'Shadow Mode' })
    // The saved choice (text tabs) arrives a moment after the first draw, which has the default icon bar.
    await waitFor(() =>
      expect(
        within(screen.getByRole('navigation', { name: 'Shadow Mode' }))
          .getAllByRole('link')
          .map((link) => link.textContent),
      ).toEqual([
        'Home',
        'Library',
        'Store',
        'Wishlist',
        'Collections',
        'Saves',
      ]),
    )
    expect(
      within(screen.getByRole('navigation', { name: 'Shadow Mode' })).getByRole(
        'link',
        {
          name: 'Home',
        },
      ),
    ).toHaveAttribute('aria-current', 'page')
    expect(nav).toBeTruthy()
    expect(await screen.findByText('Saves safe')).toBeVisible()
  })

  it('shows Spotlight on Obsidian and Rows on Aurora unless a layout is chosen', async () => {
    configure()
    const first = open()
    expect(await screen.findByText('Continue playing')).toBeVisible()
    expect(document.querySelector('.tv-spotlight')).not.toBeNull()
    first.unmount()
    configure({ theme: 'aurora' })
    const second = open()
    await screen.findByText('Continue playing')
    await waitFor(() =>
      expect(document.querySelector('.tv-rows')).not.toBeNull(),
    )
    second.unmount()
    configure({ theme: 'aurora', settings: { tvLayout: 'spotlight' } })
    open()
    await screen.findByText('Continue playing')
    await waitFor(() =>
      expect(document.querySelector('.tv-spotlight')).not.toBeNull(),
    )
  })

  it('B on the TV home stays; on a details page it goes back', async () => {
    configure()
    open('/tv/game/game-1')
    expect(
      await screen.findByRole('tab', { name: 'Overview', selected: true }),
    ).toBeVisible()
    act(() => emitAction('back'))
    expect(await screen.findByText('Continue playing')).toBeVisible()
    act(() => emitAction('back'))
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(screen.getByText('Continue playing')).toBeVisible()
    expect(couchIpc.fullscreen).not.toHaveBeenCalledWith(false)
  })

  it('draws one TV header on every screen; details shows Back in it instead of the tabs', async () => {
    configure()
    const view = open('/tv/game/game-1')
    await screen.findByRole('tab', { name: 'Overview', selected: true })
    expect(document.querySelectorAll('header')).toHaveLength(1)
    expect(await screen.findAllByText('Saves safe')).toHaveLength(1)
    expect(document.querySelectorAll('.tv-clock')).toHaveLength(1)
    expect(document.querySelectorAll('.tv-avatar')).toHaveLength(1)
    expect(document.querySelector('.tv-top__back')).toHaveTextContent('Back')
    expect(screen.queryByRole('navigation', { name: 'Shadow Mode' })).toBeNull()
    view.unmount()
    open('/tv/library')
    await screen.findByRole('navigation', { name: 'Shadow Mode' })
    expect(document.querySelectorAll('header')).toHaveLength(1)
    expect(await screen.findAllByText('Saves safe')).toHaveLength(1)
  })

  it('LT and RT switch the top tabs on every TV screen; LB and RB leave the tabs alone (C3)', async () => {
    configure()
    open('/tv/library')
    await screen.findByRole('navigation', { name: 'Shadow Mode' })
    const current = () =>
      screen
        .getByRole('navigation', { name: 'Shadow Mode' })
        .querySelector('[aria-current="page"]')?.textContent
    expect(current()).toBe('Library')
    // pageDown is RT, pageUp is LT: Library, Store, Wishlist, and back.
    act(() => emitAction('pageDown'))
    await waitFor(() => expect(current()).toBe('Store'))
    act(() => emitAction('pageDown'))
    await waitFor(() => expect(current()).toBe('Wishlist'))
    act(() => emitAction('pageUp'))
    await waitFor(() => expect(current()).toBe('Store'))
    // A screen with nothing to switch with LB/RB stays where it is.
    act(() => emitAction('pageDown'))
    await waitFor(() => expect(current()).toBe('Wishlist'))
    act(() => emitAction('next'))
    act(() => emitAction('previous'))
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(current()).toBe('Wishlist')
  })

  it('LB and RB switch the details tabs', async () => {
    configure()
    open('/tv/game/game-1')
    await screen.findByRole('tab', { name: 'Overview', selected: true })
    act(() => emitAction('next'))
    expect(
      await screen.findByRole('tab', { name: 'Achievements', selected: true }),
    ).toBeVisible()
    act(() => emitAction('previous'))
    expect(
      await screen.findByRole('tab', { name: 'Overview', selected: true }),
    ).toBeVisible()
    act(() => emitAction('previous'))
    expect(
      await screen.findByRole('tab', { name: 'News', selected: true }),
    ).toBeVisible()
  })
})

describe('TV Library', () => {
  it('asks for the covers of the next rows, and of the next games along the row, when a game takes focus (D75)', async () => {
    configure()
    vi.spyOn(libraryIpc, 'page').mockImplementation(async (offset, limit) => ({
      revision: 1,
      total: 60,
      unfilteredTotal: 60,
      installedTotal: 60,
      items: Array.from({ length: Math.min(limit, 60 - offset) }, (_, i) =>
        game(offset + i, { coverId: `cover-${offset + i}` }),
      ),
    }))
    open('/tv/library')
    await waitFor(() =>
      expect(document.querySelectorAll('.tv-cover').length).toBeGreaterThan(12),
    )
    vi.mocked(warmCovers).mockClear()
    // A game of the first row (six to a row, so games 0 to 5).
    const tile = document.querySelector<HTMLElement>('[data-game-id="game-1"]')!
    act(() => tile.focus())
    const asked = vi.mocked(warmCovers).mock.calls.at(-1)?.[1]
    // Along its row first (games 2 to 5), then the two rows below (games 6 to 17), none behind it.
    expect(asked).toEqual(
      Array.from({ length: 16 }, (_, n) => `cover-${2 + n}`),
    )
  })

  it('shows the focused tile at its steady 1.06 and puts it back when focus leaves (D54 spring, instant here)', async () => {
    configure()
    open('/tv/library')
    await waitFor(() =>
      expect(document.querySelectorAll('.tv-cover').length).toBeGreaterThan(1),
    )
    const [first, second] = [
      ...document.querySelectorAll<HTMLElement>('.tv-cover'),
    ]
    const art = (tile: HTMLElement) =>
      tile.querySelector<HTMLElement>('.tv-cover__art')!
    fireEvent.focusIn(first!)
    await waitFor(() => expect(art(first!).style.transform).toBe('scale(1.06)'))
    fireEvent.focusOut(first!)
    fireEvent.focusIn(second!)
    await waitFor(() => expect(art(first!).style.transform).toBe(''))
    expect(art(second!).style.transform).toBe('scale(1.06)')
  })

  it('keeps a 5,000-game portrait grid virtualized and switches filters with LB/RB', async () => {
    configure()
    open('/tv/library')
    expect(
      await screen.findByRole('tab', { name: /All/, selected: true }),
    ).toBeVisible()
    await waitFor(() =>
      expect(document.querySelectorAll('.tv-cover').length).toBeGreaterThan(0),
    )
    expect(document.querySelectorAll('.tv-cover').length).toBeLessThan(80)
    act(() => emitAction('next'))
    expect(
      await screen.findByRole('tab', { name: /Installed/, selected: true }),
    ).toBeVisible()
    await waitFor(() =>
      expect(libraryIpc.page).toHaveBeenCalledWith(
        0,
        120,
        'installed',
        '',
        expect.anything(),
      ),
    )
  })

  it('keeps landscape rows, one row per filter, when Obsidian picks Landscape', async () => {
    configure({ settings: { tvLibraryStyle: 'landscape' } })
    open('/tv/library')
    expect(await screen.findByText('All games')).toBeVisible()
    expect(await screen.findByText('Recently played')).toBeVisible()
    await waitFor(() =>
      expect(document.querySelectorAll('.tv-landscape').length).toBeGreaterThan(
        0,
      ),
    )
  })

  it('lists the library one game a line on Studio (STV2): rank, store and time, same open action', async () => {
    configure({ theme: 'studio', total: 5 })
    open('/tv/library')
    await waitFor(() =>
      expect(document.querySelectorAll('.tv-list-row').length).toBe(5),
    )
    const rows = document.querySelectorAll<HTMLElement>('.tv-list-row')
    expect(rows[0]!.querySelector('.tv-list-row__rank')).toHaveTextContent('01')
    expect(rows[1]!.querySelector('.tv-list-row__rank')).toHaveTextContent('02')
    expect(rows[0]!.querySelector('.tv-list-row__title')).toHaveTextContent(
      'A Game 0',
    )
    expect(document.querySelector('.tv-cover')).toBeNull()
  })

  it('shows the AU4 grid on Aurora: focused art on top, four cards a row, title on the art', async () => {
    configure({ theme: 'aurora', total: 40 })
    open('/tv/library')
    expect(await screen.findByText('ALL · 40')).toBeVisible()
    expect(
      await screen.findByRole('heading', { level: 1, name: 'A Game 0' }),
    ).toBeVisible()
    expect(screen.getByText('Steam · Played for 3 hours')).toBeVisible()
    await waitFor(() =>
      expect(
        document.querySelector('.tv-library--orbit .tv-library__row'),
      ).not.toBeNull(),
    )
    const row = document.querySelector('.tv-library--orbit .tv-library__row')!
    expect(row.querySelectorAll('.tv-landscape')).toHaveLength(4)
    expect(
      row.querySelector('.tv-landscape__art .tv-landscape__title')?.textContent,
    ).toBe('A Game 0')
    // The hero follows focus.
    const second = row.querySelectorAll<HTMLElement>('.tv-landscape')[1]!
    act(() => second.focus())
    expect(
      await screen.findByRole('heading', { level: 1, name: 'B Game 1' }),
    ).toBeVisible()
    // LB/RB still switch the filter pills, as on Obsidian (D44).
    act(() => emitAction('next'))
    expect(
      await screen.findByRole('tab', { name: /Installed/, selected: true }),
    ).toBeVisible()
    expect(await screen.findByText('INSTALLED · 40')).toBeVisible()
  })

  it('jumps A–Z by first letter', () => {
    const items = ['Alpha', 'Atlas', 'Beta', 'Bolt', 'Cave'].map(
      (title, i) => ({
        ...game(i),
        title,
      }),
    )
    expect(jumpIndex(items, 0, 1)).toBe(2)
    expect(jumpIndex(items, 2, 1)).toBe(4)
    expect(jumpIndex(items, 4, -1)).toBe(2)
    expect(jumpIndex(items, 1, -1)).toBeNull()
  })
})

describe('TV menus', () => {
  it('≡ opens the quick menu with the game and Shadow Mode items', async () => {
    configure()
    open()
    await screen.findByText('Continue playing')
    act(() => emitAction('menu'))
    const menu = await screen.findByRole('dialog', { name: 'Quick menu' })
    expect(
      within(menu).getByRole('button', { name: /Home layout/ }),
    ).toBeVisible()
    expect(
      within(menu).getByRole('button', { name: /Back to desktop/ }),
    ).toBeVisible()
    fireEvent.click(within(menu).getByRole('button', { name: /Home layout/ }))
    await waitFor(() =>
      expect(couchIpc.save).toHaveBeenCalledWith(
        expect.objectContaining({ tvLayout: 'rows' }),
      ),
    )
  })

  it('holding ≡ (or M) opens the power menu; restart asks again', async () => {
    configure()
    open()
    await screen.findByText('Continue playing')
    fireEvent.keyDown(window, { key: 'm' })
    const power = await screen.findByRole(
      'dialog',
      { name: 'Power' },
      { timeout: 2000 },
    )
    fireEvent.keyUp(window, { key: 'm' })
    expect(
      within(power).getByRole('button', { name: /Exit Shadow Mode/ }),
    ).toBeVisible()
    fireEvent.click(within(power).getByRole('button', { name: /Restart PC/ }))
    const confirm = await screen.findByRole('dialog', {
      name: 'Restart this PC now?',
    })
    // The safe choice takes focus first.
    await waitFor(() =>
      expect(
        within(confirm).getByRole('button', { name: /Cancel/ }),
      ).toHaveFocus(),
    )
    expect(windowIpc.power).not.toHaveBeenCalled()
    // Restart is the red button, never the one focus starts on.
    expect(
      within(confirm).getByRole('button', { name: 'Restart PC' }),
    ).not.toHaveFocus()
    fireEvent.click(within(confirm).getByRole('button', { name: 'Restart PC' }))
    await waitFor(() => expect(windowIpc.power).toHaveBeenCalledWith('restart'))
  })

  it('Exit Shadow Mode in the power menu returns to the desktop', async () => {
    configure()
    open()
    await screen.findByText('Continue playing')
    fireEvent.keyDown(window, { key: 'm' })
    const power = await screen.findByRole(
      'dialog',
      { name: 'Power' },
      { timeout: 2000 },
    )
    fireEvent.click(
      within(power).getByRole('button', { name: /Exit Shadow Mode/ }),
    )
    // Exit Shadow Mode never asks.
    expect(screen.queryByRole('dialog', { name: /Close|Sleep/ })).toBeNull()
    await waitFor(() => expect(couchIpc.fullscreen).toHaveBeenCalledWith(false))
  })

  it('Sleep asks first with Cancel focused; Cancel never sleeps', async () => {
    configure()
    open()
    await screen.findByText('Continue playing')
    fireEvent.keyDown(window, { key: 'm' })
    const power = await screen.findByRole(
      'dialog',
      { name: 'Power' },
      { timeout: 2000 },
    )
    fireEvent.keyUp(window, { key: 'm' })
    fireEvent.click(within(power).getByRole('button', { name: /Sleep PC/ }))
    const confirm = await screen.findByRole('dialog', {
      name: 'Put this PC to sleep now?',
    })
    await waitFor(() =>
      expect(
        within(confirm).getByRole('button', { name: /Cancel/ }),
      ).toHaveFocus(),
    )
    fireEvent.click(within(confirm).getByRole('button', { name: /Cancel/ }))
    expect(await screen.findByRole('dialog', { name: 'Power' })).toBeVisible()
    expect(windowIpc.power).not.toHaveBeenCalled()
  })

  it('Close SHADOW HUB closes at once, and asks only while saves are busy', async () => {
    configure()
    const view = open()
    await screen.findByText('Continue playing')
    const openPower = async () => {
      fireEvent.keyDown(window, { key: 'm' })
      const power = await screen.findByRole(
        'dialog',
        { name: 'Power' },
        { timeout: 2000 },
      )
      fireEvent.keyUp(window, { key: 'm' })
      return power
    }
    let power = await openPower()
    fireEvent.click(
      within(power).getByRole('button', { name: /Close SHADOW HUB/ }),
    )
    await waitFor(() => expect(windowIpc.close).toHaveBeenCalledTimes(1))
    view.unmount()

    configure()
    vi.spyOn(saveIpc, 'view').mockResolvedValue({
      ...saveView([]),
      busy: true,
    })
    open()
    await screen.findByText('Continue playing')
    power = await openPower()
    await waitFor(() =>
      expect(
        within(power).getByRole('button', { name: /Close SHADOW HUB/ }),
      ).toHaveTextContent('asks first'),
    )
    fireEvent.click(
      within(power).getByRole('button', { name: /Close SHADOW HUB/ }),
    )
    const confirm = await screen.findByRole('dialog', {
      name: 'Close SHADOW HUB now?',
    })
    expect(confirm).toHaveTextContent('backup or Cloud sync is still running')
    // Still only the first (direct) close.
    expect(windowIpc.close).toHaveBeenCalledTimes(1)
    fireEvent.click(
      within(confirm).getByRole('button', { name: 'Close SHADOW HUB' }),
    )
    await waitFor(() => expect(windowIpc.close).toHaveBeenCalledTimes(2))
  })
})

describe('controller hints and names (D27)', () => {
  const pad = (id: string): Pad => ({
    index: 0,
    id,
    mapping: 'standard',
    connected: true,
    buttons: [],
    axes: [],
  })
  const withPad = (value: Pad | null, node: React.ReactNode) =>
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ControllerContext.Provider
          value={{
            settings: defaultCouchSettings,
            pads: value ? [value] : [],
            active: value ? 0 : null,
            select: () => {},
            save: async () => {},
            available: true,
          }}
        >
          {node}
        </ControllerContext.Provider>
      </QueryClientProvider>,
    )
  const hints = [
    { action: 'confirm' as const, label: 'Select' },
    { action: 'back' as const, label: 'Back' },
    { action: 'favorite' as const, label: 'Favorite' },
  ]

  it('names pads in plain words and never shows the device id', () => {
    expect(
      padName(
        pad(
          'DualSense Wireless Controller (STANDARD GAMEPAD Vendor: 054c Product: 0ce6)',
        ),
      ),
    ).toBe('DualSense Wireless Controller')
    expect(
      padName(
        pad(
          'Wireless Controller (STANDARD GAMEPAD Vendor: 054c Product: 09cc)',
        ),
      ),
    ).toBe('DualShock 4')
    expect(
      padName(
        pad('DualSense Edge Wireless Controller (Vendor: 054c Product: 0df2)'),
      ),
    ).toBe('DualSense Edge')
    expect(padName(pad('Xbox 360 Controller (XInput STANDARD GAMEPAD)'))).toBe(
      'Xbox Controller',
    )
    expect(
      padFamily(pad('Some Generic Pad (Vendor: 1234 Product: 5678)')),
    ).toBe('xbox')
  })

  it('uses each device’s own glyphs: DualSense, DualShock 4 and Xbox', () => {
    const glyphs = (container: HTMLElement) =>
      [...container.querySelectorAll<HTMLElement>('.sh-pad-key')].map(
        (key) => `${key.dataset.model}/${key.dataset.button}.svg`,
      )
    const ps5 = withPad(
      pad('DualSense Wireless Controller (Vendor: 054c Product: 0ce6)'),
      <TvHints hints={hints} />,
    )
    expect(glyphs(ps5.container)).toEqual([
      'dualsense/south.svg',
      'dualsense/east.svg',
      'dualsense/north.svg',
    ])
    expect(screen.getByText('Cross')).toBeInTheDocument()
    expect(screen.getByText('Triangle')).toBeInTheDocument()
    ps5.unmount()
    const ds4 = withPad(
      pad('Wireless Controller (STANDARD GAMEPAD Vendor: 054c Product: 09cc)'),
      <TvHints hints={hints} />,
    )
    expect(glyphs(ds4.container)[0]).toBe('dualshock4/south.svg')
    ds4.unmount()
    const xbox = withPad(
      pad('Xbox 360 Controller (XInput STANDARD GAMEPAD)'),
      <TvHints hints={hints} />,
    )
    expect(glyphs(xbox.container)).toEqual([
      'xbox/south.svg',
      'xbox/east.svg',
      'xbox/north.svg',
    ])
    expect(screen.getByText('A')).toBeInTheDocument()
    // Each glyph is a real image from the bundle; it is decorative and its name is read out.
    expect(
      decodeURIComponent(
        xbox.container
          .querySelector('.sh-pad-key__glyph')!
          .getAttribute('src')!,
      ),
    ).toContain('xbox_button_a.svg')
    expect(xbox.container.querySelector('.sh-pad-key__glyph')).toHaveAttribute(
      'alt',
      '',
    )
    xbox.unmount()
  })

  it('names Create on DualSense and Share on DualShock 4, never the PS or Guide button', () => {
    expect(buttonName('dualsense', 'view')).toBe('Create')
    expect(buttonName('dualshock4', 'view')).toBe('Share')
    expect(buttonName('xbox', 'menu')).toBe('Menu')
    expect(
      padModel(
        pad('DualSense Edge Wireless Controller (Vendor: 054c Product: 0df2)'),
      ),
    ).toBe('dualsense')
  })

  it('shows keyboard keys and asks for a button when no pad is in use', () => {
    const view = withPad(null, <TvHints hints={hints} />)
    expect(
      screen.getByText('Press any button on your controller'),
    ).toBeVisible()
    expect(view.container.textContent).toContain('EnterSelect')
    expect(view.container.textContent).toContain('EscBack')
    // F stands in for Y (Favorite) on the keyboard.
    expect(view.container.textContent).toContain('FFavorite')
  })
})

describe('rumble', () => {
  it('rumbles only when allowed, never while a game runs', () => {
    const playEffect = vi.fn(() => Promise.resolve())
    vi.stubGlobal('navigator', {
      ...navigator,
      getGamepads: () => [{ vibrationActuator: { playEffect } }],
    })
    // The motion conditions are module state another test may have left on; this one is about rumble.
    setMotionConditions({ gameRunning: false, performanceMode: false })
    configureRumble({ enabled: false, padIndex: 0 })
    expect(pulse('tick')).toBe(false)
    configureRumble({ enabled: true, padIndex: 0 })
    expect(pulse('confirm')).toBe(true)
    expect(playEffect).toHaveBeenCalledWith(
      'dual-rumble',
      expect.objectContaining({ duration: 90 }),
    )
    setMotionConditions({ gameRunning: true })
    expect(pulse('confirm')).toBe(false)
    setMotionConditions({ gameRunning: false })
    vi.unstubAllGlobals()
  })
})

describe('TV Home layouts (part B)', () => {
  it('shows Inspector, Shelf and Wall when chosen; the quick menu steps through all five', async () => {
    for (const [layout, selector] of [
      ['inspector', '.tv-inspector'],
      ['shelf', '.tv-shelf'],
      ['wall', '.tv-wall'],
    ] as const) {
      configure({ settings: { tvLayout: layout } })
      const view = open()
      await waitFor(() =>
        expect(document.querySelector(selector)).not.toBeNull(),
      )
      view.unmount()
    }
    configure({ settings: { tvLayout: 'wall' } })
    open()
    await waitFor(() =>
      expect(document.querySelector('.tv-wall')).not.toBeNull(),
    )
    act(() => emitAction('menu'))
    const menu = await screen.findByRole('dialog', { name: 'Quick menu' })
    const item = within(menu).getByRole('button', { name: /Home layout/ })
    expect(item).toHaveTextContent('Wall')
    fireEvent.click(item)
    await waitFor(() =>
      expect(couchIpc.save).toHaveBeenCalledWith(
        expect.objectContaining({ tvLayout: 'spotlight' }),
      ),
    )
  })

  it('Inspector lists games beside the focused one; LB/RB switch its filters', async () => {
    configure({ settings: { tvLayout: 'inspector' } })
    open()
    const list = await screen.findByRole('list', { name: 'Games' })
    await waitFor(() =>
      expect(within(list).getAllByRole('listitem').length).toBeGreaterThan(1),
    )
    fireEvent.focus(within(list).getAllByRole('listitem')[1]!)
    await waitFor(() =>
      expect(document.querySelector('.tv-inspector__name')).toHaveTextContent(
        'B Game 1',
      ),
    )
    act(() => emitAction('next'))
    await waitFor(() =>
      expect(libraryIpc.page).toHaveBeenCalledWith(
        0,
        60,
        'installed',
        '',
        expect.objectContaining({ sort: 'recent' }),
      ),
    )
    // The nav tabs stay where they were.
    expect(
      within(screen.getByRole('navigation', { name: 'Shadow Mode' })).getByRole(
        'link',
        {
          name: 'Home',
        },
      ),
    ).toHaveAttribute('aria-current', 'page')
  })

  it('Y on a game is Favorite everywhere, Wall included; View opens search', async () => {
    configure({ settings: { tvLayout: 'wall' } })
    vi.spyOn(metadataIpc, 'collection').mockResolvedValue()
    const view = open()
    await waitFor(() =>
      expect(document.querySelector('.tv-wall__grid .tv-cover')).not.toBeNull(),
    )
    const cover = document.querySelector<HTMLElement>(
      '.tv-wall__grid .tv-cover',
    )!
    act(() => cover.focus())
    act(() => emitAction('favorite'))
    await waitFor(() =>
      expect(metadataIpc.collection).toHaveBeenCalledWith(
        expect.objectContaining({ gameId: 'game-0', favorite: true }),
        1,
      ),
    )
    expect(await screen.findByText('Added to Favorites')).toBeVisible()
    expect(screen.queryByRole('textbox', { name: 'Search text' })).toBeNull()
    // The hint bar says so, and F does the same without a controller.
    expect(screen.getByLabelText('Controls')).toHaveTextContent('Favorite')
    fireEvent.keyDown(window, { key: 'f' })
    await waitFor(() => expect(metadataIpc.collection).toHaveBeenCalledTimes(2))
    view.unmount()
    configure()
    open()
    await screen.findByText('Continue playing')
    act(() => emitAction('search'))
    expect(
      await screen.findByRole('textbox', { name: 'Search text' }),
    ).toBeVisible()
    // Search is not a tab: none of them is marked current.
    expect(
      within(screen.getByRole('navigation', { name: 'Shadow Mode' }))
        .getAllByRole('link')
        .filter((link) => link.getAttribute('aria-current')),
    ).toHaveLength(0)
  })
})

describe('TV search (D3)', () => {
  it('types on the on-screen keyboard, shows live results, and keeps the keyboard open on no match', async () => {
    configure()
    vi.spyOn(collectionsIpc, 'list').mockResolvedValue([
      { id: 'c1', name: 'Racing', gameCount: 3, createdAt: 0, updatedAt: 0 },
    ])
    vi.mocked(libraryIpc.page).mockImplementation(
      async (_offset, _limit, _filter, query) => {
        const items = query?.includes('zz') ? [] : [game(1), game(2)]
        return {
          revision: 1,
          total: items.length,
          unfilteredTotal: 5000,
          installedTotal: 5000,
          items,
        }
      },
    )
    open('/tv/search')
    const field = await screen.findByRole('textbox', { name: 'Search text' })
    fireEvent.click(screen.getByRole('button', { name: 'r' }))
    act(() => screen.getByRole('button', { name: 'r' }).focus())
    expect(field.textContent).toBe('r')
    // Y types a space, X deletes it again.
    act(() => emitAction('favorite'))
    expect(field.textContent).toBe('r ')
    act(() => emitAction('options'))
    expect(field.textContent).toBe('r')
    expect(await screen.findByText('2 games · 1 collection')).toBeVisible()
    expect(document.querySelector('.tv-search__name')).toHaveTextContent(
      'B Game 1',
    )
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
    fireEvent.click(screen.getByRole('button', { name: 'z' }))
    fireEvent.click(screen.getByRole('button', { name: 'z' }))
    expect(await screen.findByText(/Nothing matches/)).toHaveTextContent('zz')
    expect(field).toBeVisible()
  })
})

describe('Shadow Mode follows Settings (5.7)', () => {
  it('with Open details first off, A on a game plays it and X opens its details', async () => {
    configure()
    vi.spyOn(uiIpc, 'get').mockResolvedValue({
      ...defaultUiPreferences,
      openDetailsFirst: false,
    })
    vi.spyOn(playIpc, 'choices').mockResolvedValue([
      {
        associationId: 'game-0-source',
        label: 'Steam',
        preferred: true,
        available: true,
        message: null,
      },
    ] as never)
    const launch = vi.spyOn(playIpc, 'launch').mockResolvedValue({} as never)
    open('/tv/library')
    await waitFor(() =>
      expect(document.querySelectorAll('.tv-cover').length).toBeGreaterThan(0),
    )
    const first = document.querySelector<HTMLElement>('[data-game-id]')!
    act(() => first.focus())
    await waitFor(() => expect(uiIpc.get).toHaveBeenCalled())
    act(() => emitAction('confirm'))
    await waitFor(() =>
      expect(launch).toHaveBeenCalledWith(
        first.dataset.gameId,
        'game-0-source',
      ),
    )
    act(() => first.focus())
    act(() => emitAction('options'))
    await waitFor(() =>
      expect(
        screen.getByRole('tab', { name: 'Overview', selected: true }),
      ).toBeVisible(),
    )
  })

  it('with Hold ≡ off, holding ≡ does not open the power menu; the quick menu offers Power…', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    configure()
    vi.spyOn(uiIpc, 'get').mockResolvedValue({
      ...defaultUiPreferences,
      holdPowerMenu: false,
    })
    open()
    await screen.findByText('Continue playing')
    await waitFor(() => expect(uiIpc.get).toHaveBeenCalled())
    fireEvent.keyDown(window, { key: 'm' })
    act(() => {
      vi.advanceTimersByTime(1500)
    })
    expect(screen.queryByRole('dialog', { name: 'Power' })).toBeNull()
    fireEvent.keyUp(window, { key: 'm' })
    const menu = await screen.findByRole('dialog', { name: 'Quick menu' })
    fireEvent.click(within(menu).getByRole('button', { name: /Power…/ }))
    expect(await screen.findByRole('dialog', { name: 'Power' })).toBeVisible()
  })
})

describe('TV quick menu (D60)', () => {
  const NAMES = [
    'Play',
    'Favorite',
    'Collection',
    'Saves',
    'Details',
    /Home layout/,
    'Search',
    'Shadow Mode settings',
    'Back to desktop',
  ]

  /** Opens the menu over the library with the first game focused. */
  async function openOver(
    options: {
      games?: Partial<LibraryItem>
      theme?: string
      /** Runs once the screen's own mocks are in place, to add or replace some. */
      before?: () => void
    } = {},
  ) {
    configure({ theme: options.theme })
    options.before?.()
    vi.mocked(libraryIpc.page).mockImplementation(async (offset, limit) => {
      const count = Math.max(0, Math.min(limit, 8 - offset))
      return {
        revision: 1,
        total: 8,
        unfilteredTotal: 8,
        installedTotal: 8,
        items: Array.from({ length: count }, (_, i) =>
          game(offset + i, {
            lastPlayedAt: Date.now() - (i + 1) * 3_600_000,
            ...options.games,
          }),
        ),
      }
    })
    open('/tv/library')
    await waitFor(() =>
      expect(
        document.querySelectorAll('[data-game-id]').length,
      ).toBeGreaterThan(0),
    )
    const card = document.querySelector<HTMLElement>('[data-game-id]')!
    act(() => card.focus())
    act(() => emitAction('menu'))
    return {
      card,
      menu: await screen.findByRole('dialog', { name: 'Quick menu' }),
    }
  }

  const buttons = (menu: HTMLElement) =>
    within(menu)
      .getAllByRole('button')
      .filter((button) => !button.hidden)

  it('shows the focused game, focuses Play and lists the rows in order, the same in every theme', async () => {
    for (const theme of ['obsidian', 'aurora', 'studio']) {
      vi.restoreAllMocks()
      const backedUp = saveView([snapshot('s1', Date.now() - 120_000)])
      backedUp.profiles[0]!.profile.gameId = 'game-0'
      vi.spyOn(cloudIpc, 'view').mockRejectedValue(new Error('offline'))
      const { menu } = await openOver({
        theme,
        before: () => vi.mocked(saveIpc.view).mockResolvedValue(backedUp),
      })
      expect(menu.querySelector('.tv-quick__title')).toHaveTextContent(
        'A Game 0',
      )
      expect(within(menu).getByText('Steam · 3 h played')).toBeVisible()
      expect(await within(menu).findByText(/Saves backed up/)).toBeVisible()
      expect(within(menu).getByText(/Last played/)).toBeVisible()
      // Play has focus when the menu opens.
      expect(document.activeElement).toHaveTextContent('Play')
      const names = buttons(menu).map((button) => button.textContent ?? '')
      const index = (needle: string | RegExp) =>
        names.findIndex((name) =>
          typeof needle === 'string'
            ? name.includes(needle)
            : needle.test(name),
        )
      const order = NAMES.map(index)
      expect(order.every((at) => at >= 0)).toBe(true)
      expect([...order].sort((a, b) => a - b)).toEqual(order)
      // Recent games and "Library" come after the Shadow Mode rows; Power is last.
      expect(index('Library')).toBeGreaterThan(index('Back to desktop'))
      expect(index('Power')).toBe(names.length - 1)
      expect(menu).toHaveClass('tv-quick')
      cleanup()
    }
  })

  it('lists the game’s actions one under the other in a list that Up and Down walk', async () => {
    const { menu } = await openOver()
    expect(menu).toHaveAttribute('data-nav', 'vertical')
    const rows = within(
      within(menu).getByRole('group', { name: 'Game' }),
    ).getAllByRole('button')
    expect(rows.map((row) => row.textContent)).toEqual([
      'FavoriteOff',
      'Collection',
      'Saves',
      'Details',
      'Rate',
      'Properties',
    ])
  })

  it('Favorite stays open and is pressed; Saves opens the game page on its Saves tab', async () => {
    const save = vi.spyOn(metadataIpc, 'collection').mockResolvedValue()
    const { menu } = await openOver()
    const favorite = within(menu).getByRole('button', { name: /^Favorite/ })
    expect(favorite).toHaveAttribute('aria-pressed', 'false')
    fireEvent.click(favorite)
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        expect.objectContaining({ gameId: 'game-0', favorite: true }),
        expect.anything(),
      ),
    )
    expect(screen.getByRole('dialog', { name: 'Quick menu' })).toBeVisible()
    fireEvent.click(within(menu).getByRole('button', { name: /^Saves/ }))
    expect(
      await screen.findByRole('tab', { name: 'Saves', selected: true }),
    ).toBeVisible()
  })

  it('changes the Home layout with the D-pad and keeps the other stored settings', async () => {
    const { menu } = await openOver()
    const row = within(menu).getByRole('button', { name: /Home layout/ })
    expect(row).toHaveTextContent('Spotlight')
    act(() => row.focus())
    act(() => emitAction('left'))
    await waitFor(() =>
      expect(couchIpc.save).toHaveBeenLastCalledWith(
        expect.objectContaining({ tvLayout: 'wall' }),
      ),
    )
    await waitFor(() => expect(row).toHaveTextContent('Wall'))
    act(() => emitAction('right'))
    await waitFor(() =>
      expect(couchIpc.save).toHaveBeenLastCalledWith(
        expect.objectContaining({ tvLayout: 'spotlight' }),
      ),
    )
    // A steps on to the next one.
    fireEvent.click(row)
    await waitFor(() =>
      expect(couchIpc.save).toHaveBeenLastCalledWith(
        expect.objectContaining({ tvLayout: 'rows' }),
      ),
    )
  })

  it('without a game it is headed Shadow Mode with Saves safe, and focus is on Home layout', async () => {
    configure()
    open('/tv/settings')
    await screen.findByRole('navigation', { name: 'Shadow Mode' })
    tvFocus.set(null)
    act(() => emitAction('menu'))
    const menu = await screen.findByRole('dialog', { name: 'Quick menu' })
    expect(within(menu).getByText('Shadow Mode')).toBeVisible()
    expect(await within(menu).findByText('Saves safe')).toBeVisible()
    expect(within(menu).getByText('SHADOW MODE')).toBeVisible()
    expect(within(menu).queryByText(/\bTV\b/)).toBeNull()
    expect(within(menu).queryByRole('button', { name: 'Play' })).toBeNull()
    expect(within(menu).queryByRole('button', { name: /^Favorite/ })).toBeNull()
    expect(document.activeElement).toHaveAccessibleName(/Home layout/)
  })

  it('on Home the game shown large counts as the focused game, with no tile focused yet (A2)', async () => {
    configure()
    open()
    await screen.findByText('Continue playing')
    tvFocus.set(null)
    act(() => emitAction('menu'))
    const menu = await screen.findByRole('dialog', { name: 'Quick menu' })
    expect(within(menu).queryByText('Shadow Mode')).toBeNull()
    expect(within(menu).getByRole('button', { name: 'Play' })).toBeVisible()
    // The sheet stays inside the scaled canvas, and the screen under it is out of reach.
    expect(menu.closest('.tv-canvas')).not.toBeNull()
    expect(document.querySelector('.tv-main')).toHaveAttribute('inert')
  })

  it('says Playing now while the game runs and A does nothing', async () => {
    const launch = vi.spyOn(playIpc, 'launch').mockResolvedValue({} as never)
    const { menu } = await openOver({
      before: () =>
        vi.spyOn(playIpc, 'statuses').mockResolvedValue([
          {
            id: 'run-1',
            gameId: 'game-0',
            state: 'running',
            startedAt: Date.now() - 12 * 60_000,
          } as never,
        ]),
    })
    const playing = await within(menu).findByRole('button', {
      name: /Playing now · 12 min/,
    })
    expect(playing).toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(playing)
    expect(launch).not.toHaveBeenCalled()
    const close = vi.spyOn(playIpc, 'close').mockResolvedValue({} as never)
    fireEvent.click(within(menu).getByRole('button', { name: 'Close game' }))
    expect(close).toHaveBeenCalledWith('run-1')
  })

  it('offers Install on the store for a game that is not installed, and hands off to it', async () => {
    vi.spyOn(playIpc, 'handoffChoices').mockResolvedValue([
      {
        associationId: 'a1',
        label: 'Steam',
        available: true,
        message: '',
      } as never,
    ])
    const handoff = vi.spyOn(playIpc, 'handoff').mockResolvedValue()
    const { menu } = await openOver({
      games: {
        installations: [
          { gameSourceId: 's-0', locationKey: 'pc', state: 'notInstalled' },
        ],
      },
    })
    const install = await within(menu).findByRole('button', {
      name: /Install on Steam/,
    })
    fireEvent.click(install)
    await waitFor(() =>
      expect(handoff).toHaveBeenCalledWith('game-0', 'a1', 'install'),
    )
  })

  it('lists the last five played games and opens one; with none played the row is gone', async () => {
    const { menu } = await openOver()
    const recent = await within(menu).findByRole('region', {
      name: 'Jump back in',
    })
    await waitFor(() =>
      expect(within(recent).getAllByRole('button').length).toBe(6),
    )
    expect(
      within(recent).getByRole('button', { name: /Library/ }),
    ).toBeVisible()
    fireEvent.click(within(recent).getAllByRole('button')[1]!)
    expect(
      await screen.findByRole('tab', { name: 'Overview', selected: true }),
    ).toBeVisible()
  })

  it('hides Jump back in when nothing was played', async () => {
    const { menu } = await openOver({ games: { lastPlayedAt: null } })
    await waitFor(() =>
      expect(within(menu).getAllByRole('button').length).toBeGreaterThan(5),
    )
    expect(
      within(menu).queryByRole('region', { name: 'Jump back in' }),
    ).toBeNull()
  })

  it('says why Install is not available when the store has no hand-off, as the desktop does', async () => {
    vi.spyOn(playIpc, 'handoffChoices').mockResolvedValue([
      {
        associationId: 'a1',
        label: 'Epic Games Store',
        available: false,
        message: 'Epic’s launcher was not found on this PC.',
      } as never,
    ])
    const handoff = vi.spyOn(playIpc, 'handoff').mockResolvedValue()
    const { menu } = await openOver({
      games: {
        installations: [
          { gameSourceId: 's-0', locationKey: 'pc', state: 'notInstalled' },
        ],
      },
    })
    const install = await within(menu).findByRole('button', {
      name: /Install on Steam/,
    })
    expect(install).toHaveAttribute('aria-disabled', 'true')
    const why = await within(menu).findByText(
      'Epic’s launcher was not found on this PC.',
    )
    expect(why).toBeVisible()
    expect(install).toHaveAccessibleDescription(
      'Epic’s launcher was not found on this PC.',
    )
    fireEvent.click(install)
    expect(handoff).not.toHaveBeenCalled()
  })

  it('without a message from the store it still says why, in the desktop wording', async () => {
    vi.spyOn(playIpc, 'handoffChoices').mockResolvedValue([])
    const { menu } = await openOver({
      games: {
        installations: [
          { gameSourceId: 's-0', locationKey: 'pc', state: 'notInstalled' },
        ],
      },
    })
    expect(
      await within(menu).findByText(
        'Install it in Steam; it shows here once it’s installed.',
      ),
    ).toBeVisible()
  })

  it('puts Last played inside the Play button, on its right', async () => {
    const { menu } = await openOver()
    const play = within(menu).getByRole('button', { name: /^Play/ })
    expect(play).toHaveTextContent(/Last played/)
    expect(within(play).getByText(/Last played/)).toHaveClass(
      'tv-quick__play-side',
    )
  })

  it('B closes it and focus goes back to the game it opened over; Power opens the power menu', async () => {
    const { card } = await openOver()
    act(() => emitAction('back'))
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Quick menu' })).toBeNull(),
    )
    expect(document.activeElement).toBe(card)
    act(() => emitAction('menu'))
    const again = await screen.findByRole('dialog', { name: 'Quick menu' })
    fireEvent.click(within(again).getByRole('button', { name: /Power/ }))
    expect(await screen.findByRole('dialog', { name: 'Power' })).toBeVisible()
  })
})

describe('TV hidden games (owner fix, 2026-11-13)', () => {
  it('shows a Hidden filter only while games are hidden; the quick menu shows a hidden game again', async () => {
    configure()
    vi.mocked(libraryIpc.counts).mockResolvedValue({
      ...(await libraryIpc.counts()),
      hidden: 0,
    })
    const first = open('/tv/library')
    const tabs = await screen.findByRole('tablist', { name: 'Filters' })
    expect(within(tabs).queryByRole('tab', { name: /Hidden/ })).toBeNull()
    first.unmount()

    vi.mocked(libraryIpc.counts).mockResolvedValue({
      ...(await libraryIpc.counts()),
      hidden: 3,
    })
    vi.mocked(metadataIpc.details).mockResolvedValue({
      gameId: 'game-0',
      title: 'A Game 0',
      revision: 2,
      collection: {
        gameId: 'game-0',
        favorite: false,
        status: null,
        hidden: true,
        updatedAt: 1,
      },
      fields: [],
      artwork: [],
      matches: [],
      refresh: [],
      audit: [],
    })
    const save = vi.spyOn(metadataIpc, 'collection').mockResolvedValue()
    open('/tv/library')
    const hidden = await screen.findByRole('tab', { name: /Hidden/ })
    expect(hidden).toHaveTextContent('3')
    await waitFor(() =>
      expect(
        document.querySelectorAll('[data-game-id]').length,
      ).toBeGreaterThan(0),
    )
    act(() => document.querySelector<HTMLElement>('[data-game-id]')!.focus())
    act(() => emitAction('menu'))
    const menu = await screen.findByRole('dialog', { name: 'Quick menu' })
    fireEvent.click(
      await within(menu).findByRole('button', { name: /Show in library/ }),
    )
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        expect.objectContaining({ gameId: 'game-0', hidden: false }),
        2,
      ),
    )
  })
})

describe('Shadow Mode settings (Batch E-TV)', () => {
  it('Glass: Glass strength is a row of its own and saves; Shadow Mode keeps the game’s art', async () => {
    configure({ theme: 'glass' })
    vi.spyOn(uiIpc, 'get').mockResolvedValue(defaultUiPreferences)
    const saveUi = vi.spyOn(uiIpc, 'save').mockImplementation(async (n) => n)
    open('/tv/settings')
    await screen.findByRole('heading', { name: 'Appearance' })
    const row = document.querySelector<HTMLElement>(
      '[data-tv-setting="glass-strength"]',
    )!
    expect(row).toHaveTextContent('Calm')
    expect(row).toHaveTextContent(/Shadow Mode always uses the game’s art/)
    act(() => row.focus())
    act(() => emitAction('right'))
    await waitFor(() =>
      expect(saveUi).toHaveBeenCalledWith(
        expect.objectContaining({ glassStrength: 'strong' }),
        expect.anything(),
      ),
    )
  })

  it('Reduce motion says what Windows is doing right now, in both states', async () => {
    configure()
    vi.spyOn(uiIpc, 'get').mockResolvedValue(defaultUiPreferences)
    const first = open('/tv/settings')
    await screen.findByRole('heading', { name: 'Appearance' })
    const motion = () =>
      document.querySelector<HTMLElement>('[data-tv-setting="motion"]')!
    // The test setup has Windows asking for less motion.
    expect(motion()).toHaveTextContent(
      'Follow Windows · animations are off in Windows',
    )
    expect(motion()).toHaveTextContent(
      '“Off” plays animations even when Windows has them off.',
    )
    first.unmount()
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: false,
      media: query,
      addEventListener() {},
      removeEventListener() {},
    }))
    configure()
    open('/tv/settings')
    await screen.findByRole('heading', { name: 'Appearance' })
    expect(motion()).toHaveTextContent(
      'Follow Windows · animations are on in Windows',
    )
  })

  it('Obsidian: categories on the left, rows with their values on the right; ‹ › and L1/R1 change them', async () => {
    configure()
    vi.spyOn(uiIpc, 'get').mockResolvedValue(defaultUiPreferences)
    const saveUi = vi.spyOn(uiIpc, 'save').mockImplementation(async (n) => n)
    open('/tv/settings')
    const categories = await screen.findByRole('navigation', {
      name: 'Shadow Mode settings categories',
    })
    expect(
      within(categories)
        .getAllByRole('button')
        .map((button) => button.textContent?.replace('›', '')),
    ).toEqual([
      'Appearance',
      'Theme',
      'Launch animation',
      'Home layout',
      'Top bar',
      'Library style',
      'Controllers',
      'Sound',
      'Games & launching',
      'System',
    ])
    expect(screen.getByRole('heading', { name: 'Appearance' })).toBeVisible()
    const layout = document.querySelector<HTMLElement>(
      '[data-tv-setting="layout"]',
    )!
    expect(layout).toHaveTextContent('Spotlight')
    // Every switch says its state in words (A-T1).
    expect(
      screen.getByRole('switch', { name: /Open details first/ }),
    ).toHaveTextContent('On')
    act(() => layout.focus())
    act(() => emitAction('right'))
    await waitFor(() =>
      expect(couchIpc.save).toHaveBeenCalledWith(
        expect.objectContaining({ tvLayout: 'rows' }),
      ),
    )
    act(() => emitAction('previous'))
    await waitFor(() =>
      expect(couchIpc.save).toHaveBeenLastCalledWith(
        expect.objectContaining({ tvLayout: 'spotlight' }),
      ),
    )
    const performance = screen.getByRole('switch', { name: /Performance mode/ })
    act(() => performance.focus())
    act(() => emitAction('confirm'))
    await waitFor(() =>
      expect(saveUi).toHaveBeenLastCalledWith(
        expect.objectContaining({ performanceMode: true }),
        expect.anything(),
      ),
    )
    // Focusing a category shows its rows.
    act(() => within(categories).getByRole('button', { name: /Sound/ }).focus())
    expect(await screen.findByRole('heading', { name: 'Sound' })).toBeVisible()
    expect(screen.getByText('Always muted')).toBeVisible()
  })

  it('Aurora: categories as cards with their values; A opens one, B goes back to the cards', async () => {
    configure({ theme: 'aurora' })
    vi.spyOn(uiIpc, 'get').mockResolvedValue(defaultUiPreferences)
    open('/tv/settings')
    const cards = await screen.findByRole('region', {
      name: 'Shadow Mode settings',
    })
    expect(within(cards).getByText('Choose a card to change it.')).toBeVisible()
    const appearance = within(cards).getByRole('button', {
      name: /Appearance/,
    })
    expect(appearance).toHaveTextContent('Aurora · Rows')
    // W-T1: Games & system has a neutral icon, not the power symbol.
    const games = within(cards).getByRole('button', { name: /Games & system/ })
    expect(games).toHaveTextContent('⚙')
    expect(games).not.toHaveTextContent('⏻')
    act(() => appearance.focus())
    act(() => emitAction('confirm'))
    expect(
      await screen.findByRole('heading', { name: 'Appearance' }),
    ).toBeVisible()
    // A puts focus on the category's first option.
    await waitFor(() =>
      expect(document.activeElement).toHaveAttribute(
        'data-tv-setting',
        'theme',
      ),
    )
    act(() => emitAction('back'))
    expect(await screen.findByText('Choose a card to change it.')).toBeVisible()
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /Appearance/ })).toHaveFocus(),
    )
  })
})

describe('Shadow Mode settings: changing the theme keeps the place', () => {
  const row = (id: string) =>
    document.querySelector<HTMLElement>(`[data-tv-setting="${id}"]`)!
  const ORDER = ['obsidian', 'aurora', 'studio', 'glass']
  /** The theme the page is drawn in now; the settings store the one asked for, as the app does. */
  function start(theme: string) {
    configure({ theme })
    let resolvedThemeId = theme
    vi.spyOn(appearanceIpc, 'update').mockImplementation(async (next) => {
      resolvedThemeId = next.themeId
      return {
        ...fallbackAppearance,
        activeThemeId: resolvedThemeId,
        resolvedThemeId,
      }
    })
    vi.spyOn(uiIpc, 'get').mockResolvedValue(defaultUiPreferences)
    vi.spyOn(uiIpc, 'save').mockImplementation(async (next) => next)
    return () => resolvedThemeId
  }
  const drawn = (theme: string) =>
    waitFor(() => {
      expect(document.documentElement.dataset.theme).toBe(theme)
      expect(document.querySelector('.tv-set--aurora') !== null).toBe(
        theme === 'aurora',
      )
    })
  /** Opens the settings in a theme, then one of its pages with the controller's A. */
  async function openPage(theme: string, page: string) {
    const now = start(theme)
    open('/tv/settings')
    await drawn(theme)
    const home = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(
        `[data-tv-category="${page}"]`,
      )
      expect(found).not.toBeNull()
      return found!
    })
    act(() => home.focus())
    act(() => emitAction('confirm'))
    await waitFor(() =>
      expect(document.activeElement).toHaveAttribute('data-tv-setting'),
    )
    return now
  }
  const steps: [string, (by: 1 | -1) => void][] = [
    ['the controller', (by) => emitAction(by === 1 ? 'right' : 'left')],
    ['L1 and R1', (by) => emitAction(by === 1 ? 'next' : 'previous')],
    [
      'the keyboard',
      (by) =>
        void fireEvent.keyDown(document.activeElement!, {
          key: by === 1 ? 'ArrowRight' : 'ArrowLeft',
        }),
    ],
  ]

  it.each(steps)(
    'Appearance: ‹ › with %s goes through every theme and back, on the same row',
    async (_, press) => {
      const now = await openPage('obsidian', 'appearance')
      expect(row('theme')).toHaveFocus()
      const themes = [...ORDER.slice(1), ORDER[0]!]
      for (const [by, order] of [
        [1, themes],
        [-1, [...ORDER].reverse()],
      ] as const)
        for (const theme of order) {
          act(() => press(by))
          await drawn(theme)
          expect(now()).toBe(theme)
          expect(row('theme')).toHaveFocus()
          expect(
            screen.getByRole('heading', { name: 'Appearance' }),
          ).toBeVisible()
        }
    },
  )

  it('Theme: choosing each theme stays on the Theme page, on the row pressed', async () => {
    await openPage('aurora', 'theme')
    for (const theme of ['obsidian', 'glass', 'aurora', 'studio', 'aurora']) {
      act(() => row(`theme-${theme}`).focus())
      act(() => emitAction('confirm'))
      await drawn(theme)
      expect(row(`theme-${theme}`)).toHaveFocus()
      expect(row(`theme-${theme}`)).toBeChecked()
      expect(screen.getByRole('heading', { name: 'Theme' })).toBeVisible()
    }
  })

  it('goes back to where each way of drawing was scrolled', async () => {
    await openPage('obsidian', 'theme')
    document.querySelector('.tv-set__panel')!.scrollTop = 40
    act(() => row('theme-aurora').focus())
    act(() => emitAction('confirm'))
    await drawn('aurora')
    document.querySelector('.tv-set--aurora')!.scrollTop = 25
    act(() => row('theme-studio').focus())
    act(() => emitAction('confirm'))
    await drawn('studio')
    expect(document.querySelector('.tv-set__panel')!.scrollTop).toBe(40)
    act(() => row('theme-aurora').focus())
    act(() => emitAction('confirm'))
    await drawn('aurora')
    expect(document.querySelector('.tv-set--aurora')!.scrollTop).toBe(25)
  })

  it('Graphite, Silver, Home layout and Library style keep the row too', async () => {
    await openPage('aurora', 'appearance')
    for (const id of ['palette', 'layout', 'style']) {
      act(() => row(id).focus())
      for (const by of ['right', 'right', 'left'] as const) {
        const before = row(id).textContent
        act(() => emitAction(by))
        await waitFor(() => expect(row(id).textContent).not.toBe(before))
        expect(row(id)).toHaveFocus()
        expect(
          screen.getByRole('heading', { name: 'Appearance' }),
        ).toBeVisible()
      }
    }
  })

  it.each([
    ['obsidian', 'aurora'],
    ['aurora', 'studio'],
    ['obsidian', 'glass'],
  ])(
    'after %s to %s, Back goes to the settings home on that page',
    async (from, to) => {
      await openPage(from, 'theme')
      act(() => row(`theme-${to}`).focus())
      act(() => emitAction('confirm'))
      await drawn(to)
      act(() => emitAction('back'))
      await waitFor(() =>
        expect(document.activeElement).toHaveAttribute(
          'data-tv-category',
          'theme',
        ),
      )
      if (to === 'aurora')
        expect(screen.getByText('Choose a card to change it.')).toBeVisible()
      // Once more leaves the settings, as before.
      act(() => emitAction('back'))
      await waitFor(() => expect(document.querySelector('.tv-set')).toBeNull())
    },
  )
})

describe('Shadow Mode settings: the Aurora palette (D61)', () => {
  it('Aurora has a Palette option (Graphite or Silver) that ‹ › changes; the other themes do not', async () => {
    configure({ theme: 'aurora' })
    vi.spyOn(uiIpc, 'get').mockResolvedValue(defaultUiPreferences)
    const saveUi = vi.spyOn(uiIpc, 'save').mockImplementation(async (n) => n)
    const view = open('/tv/settings')
    const cards = await screen.findByRole('region', {
      name: 'Shadow Mode settings',
    })
    const appearance = within(cards).getByRole('button', {
      name: /Appearance/,
    })
    act(() => appearance.focus())
    act(() => emitAction('confirm'))
    await waitFor(() =>
      expect(
        document.querySelector('[data-tv-setting="palette"]'),
      ).not.toBeNull(),
    )
    const row = document.querySelector<HTMLElement>(
      '[data-tv-setting="palette"]',
    )!
    expect(row).toHaveTextContent('Aurora palette')
    expect(row).toHaveTextContent('Graphite')
    act(() => row.focus())
    act(() => emitAction('right'))
    await waitFor(() =>
      expect(saveUi).toHaveBeenLastCalledWith(
        expect.objectContaining({ auroraPalette: 'silver' }),
        expect.anything(),
      ),
    )
    view.unmount()
    configure()
    vi.spyOn(uiIpc, 'get').mockResolvedValue(defaultUiPreferences)
    open('/tv/settings')
    await screen.findByRole('navigation', {
      name: 'Shadow Mode settings categories',
    })
    expect(document.querySelector('[data-tv-setting="palette"]')).toBeNull()
  })
})

describe('TV collections (D4)', () => {
  // One long test chained a dozen waits through the TV keyboard and timed out under full-suite
  // load; each part now stands alone.
  async function collections() {
    configure()
    const racing = {
      id: 'c1',
      name: 'Racing',
      gameCount: 3,
      createdAt: 0,
      updatedAt: 0,
    }
    vi.spyOn(collectionsIpc, 'list').mockResolvedValue([racing])
    vi.spyOn(collectionsIpc, 'create').mockResolvedValue({
      ...racing,
      id: 'c2',
      name: 'rpg',
    })
    vi.spyOn(collectionsIpc, 'rename').mockResolvedValue(racing)
    vi.spyOn(collectionsIpc, 'remove').mockResolvedValue()
    open('/tv/collections')
    const lists = await screen.findByRole('list', { name: 'Your collections' })
    const item = (await within(lists).findByText('Racing')).closest('button')!
    // Real focus, not just a focus event: the first-focus loop keeps waiting while nothing in
    // the screen has focus, and under load it then focused Favorites over the test's choice.
    act(() => item.focus())
    expect(item).toHaveFocus()
    return item
  }

  it('opens a collection and shows its games', async () => {
    await collections()
    await waitFor(() =>
      expect(libraryIpc.page).toHaveBeenCalledWith(
        0,
        60,
        'collection:c1',
        '',
        expect.anything(),
      ),
    )
  })

  it('renames a collection on the keyboard: B cancels, Done saves', async () => {
    await collections()
    fireEvent.click(await screen.findByRole('button', { name: 'Rename' }))
    const field = await screen.findByRole('textbox', {
      name: 'Collection name',
    })
    expect(field.textContent).toBe('Racing')
    act(() => emitAction('back'))
    // Focus comes back to the collection that was being renamed.
    await waitFor(() =>
      expect(document.activeElement).toHaveAttribute(
        'data-collection-id',
        'c1',
      ),
    )
    fireEvent.click(await screen.findByRole('button', { name: 'Rename' }))
    fireEvent.click(await screen.findByRole('button', { name: 's' }))
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    await waitFor(() =>
      expect(collectionsIpc.rename).toHaveBeenCalledWith('c1', 'Racings'),
    )
  })

  it('asks before deleting a collection, with Keep it as the first choice', async () => {
    await collections()
    fireEvent.click(
      await screen.findByRole('button', { name: 'Delete collection…' }),
    )
    const question = await screen.findByRole('dialog', {
      name: /^Delete .+\?$/,
    })
    expect(
      within(question).getByRole('button', { name: /Keep it/ }),
    ).toHaveFocus()
    expect(
      within(question).getByRole('button', { name: 'Delete collection' }),
    ).not.toHaveFocus()
    fireEvent.click(
      within(question).getByRole('button', { name: 'Delete collection' }),
    )
    await waitFor(() =>
      expect(collectionsIpc.remove).toHaveBeenCalledWith('c1'),
    )
  })

  it('creates a collection on the keyboard', async () => {
    await collections()
    fireEvent.click(
      await screen.findByRole('button', { name: '+ New collection' }),
    )
    for (const key of ['r', 'p', 'g'])
      fireEvent.click(await screen.findByRole('button', { name: key }))
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    await waitFor(() =>
      expect(collectionsIpc.create).toHaveBeenCalledWith('rpg'),
    )
  })
})

function snapshot(id: string, createdAt: number): SaveSnapshot {
  return {
    id,
    profileId: 'p1',
    createdAt,
    reason: 'post_session',
    parentId: null,
    totalBytes: 4096,
    changedFiles: 1,
    pinned: false,
    state: 'available',
    contentHash: 'hash',
  }
}

function saveView(history: SaveSnapshot[]): SaveView {
  return {
    profiles: history.length
      ? [
          {
            profile: {
              id: 'p1',
              gameId: 'game-1',
              gameSourceId: null,
              name: 'Saves',
              active: true,
              autoBackup: true,
              createdAt: 0,
            },
            roots: [],
            history,
            bytes: 8192,
          },
        ]
      : [],
    jobs: [],
    settings: {
      autoBackup: true,
      keepLatest: 10,
      dailyDays: 7,
      capBytes: null,
    },
    totalBytes: 8192,
    busy: false,
    gameTitles: { 'game-1': 'B Game 1' },
  }
}

describe('TV saves (D5)', () => {
  it('lists games with saves; restores after asking, pins with Y and backs up with X', async () => {
    configure()
    const now = Date.now()
    vi.spyOn(saveIpc, 'view').mockResolvedValue(
      saveView([snapshot('s1', now - 60_000), snapshot('s2', now - 3_600_000)]),
    )
    vi.spyOn(cloudIpc, 'view').mockRejectedValue(new Error('offline'))
    vi.spyOn(saveIpc, 'restore').mockResolvedValue('job')
    vi.spyOn(saveIpc, 'pin').mockResolvedValue()
    vi.spyOn(saveIpc, 'backup').mockResolvedValue({
      snapshotId: 's3',
      changedFiles: 1,
      message: '',
    })
    open('/tv/saves')
    const games = await screen.findByRole('list', { name: 'Games with saves' })
    expect(within(games).getByText('B Game 1')).toBeVisible()
    expect(await screen.findByText(/2 copies/)).toBeVisible()
    // The newest snapshot is the latest, not necessarily what is on disk (after a restore it isn't).
    expect(document.querySelector('[data-snapshot-id="s1"]')).toHaveTextContent(
      'Latest',
    )
    expect(screen.queryByText(/Current/)).toBeNull()
    const older = document.querySelector<HTMLElement>(
      '[data-snapshot-id="s2"]',
    )!
    // On a game in the list Y is Favorite; on a copy the hint bar says Keep.
    act(() => within(games).getByText('B Game 1').closest('button')!.focus())
    await waitFor(() =>
      expect(screen.getByLabelText('Controls')).toHaveTextContent('Favorite'),
    )
    act(() => older.focus())
    await waitFor(() =>
      expect(screen.getByLabelText('Controls')).toHaveTextContent('Keep'),
    )
    act(() => emitAction('favorite'))
    await waitFor(() => expect(saveIpc.pin).toHaveBeenCalledWith('s2', true))
    act(() => emitAction('options'))
    await waitFor(() => expect(saveIpc.backup).toHaveBeenCalledWith('p1'))
    fireEvent.click(older)
    const question = await screen.findByRole('dialog', {
      name: /^Restore .+\?$/,
    })
    expect(question).toHaveTextContent('A safety copy of your current save')
    expect(saveIpc.restore).not.toHaveBeenCalled()
    fireEvent.click(within(question).getByRole('button', { name: 'Restore' }))
    await waitFor(() => expect(saveIpc.restore).toHaveBeenCalledWith('s2'))
  })

  it('says how to start when nothing is backed up yet', async () => {
    configure()
    vi.spyOn(saveIpc, 'view').mockResolvedValue(saveView([]))
    open('/tv/saves')
    expect(await screen.findByText('No save backups yet')).toBeVisible()
  })
})

describe('Studio TV pages (STV3, STV4, STV7)', () => {
  it('shows the game page as an album: art, mono facts, Sessions first and the recorded sessions', async () => {
    configure({ theme: 'studio' })
    const day = 86_400_000
    const now = Date.now()
    vi.spyOn(playIpc, 'time').mockResolvedValue({
      localMs: 0,
      correctionsMs: 0,
      reported: [],
      corrections: [],
      sessions: [
        {
          id: 'a',
          startedAt: now - 3 * day,
          endedAt: now - 3 * day + 6_000_000,
          gameSourceId: null,
          state: 'closed',
          endReason: null,
        },
        {
          id: 'b',
          startedAt: now - 5 * day,
          endedAt: now - 5 * day + 7_920_000,
          gameSourceId: null,
          state: 'closed',
          endReason: null,
        },
        // Never ended: it is not a recorded length, so it is not listed.
        {
          id: 'c',
          startedAt: now - day,
          endedAt: null,
          gameSourceId: null,
          state: 'open',
          endReason: null,
        },
      ],
    })
    open('/tv/game/game-1')
    expect(
      await screen.findByRole('tab', { name: 'Sessions', selected: true }),
    ).toBeVisible()
    expect(screen.queryByRole('tab', { name: 'Overview' })).toBeNull()
    for (const name of ['Achievements', 'Saves', 'News'])
      expect(screen.getByRole('tab', { name })).toBeVisible()
    expect(document.querySelector('.tv-details--album')).not.toBeNull()
    expect(document.querySelector('.tv-album__art')).not.toBeNull()
    const list = await screen.findByRole('list', { name: 'Sessions' })
    const rows = within(list).getAllByRole('listitem')
    expect(rows).toHaveLength(2)
    // Newest first, numbered from the oldest, with how long each lasted.
    expect(rows[0]).toHaveTextContent('02')
    expect(rows[0]).toHaveTextContent('1 h 40 m')
    expect(rows[1]).toHaveTextContent('01')
    expect(rows[1]).toHaveTextContent('2 h 12 m')
  })

  it('says so when no session was recorded, and keeps Overview on the other themes', async () => {
    configure({ theme: 'studio' })
    vi.spyOn(playIpc, 'time').mockResolvedValue({
      localMs: 0,
      correctionsMs: 0,
      reported: [],
      corrections: [],
      sessions: [],
    })
    const studio = open('/tv/game/game-1')
    expect(await screen.findByText('No sessions recorded yet.')).toBeVisible()
    studio.unmount()
    configure()
    open('/tv/game/game-1')
    expect(
      await screen.findByRole('tab', { name: 'Overview', selected: true }),
    ).toBeVisible()
    expect(document.querySelector('.tv-details--album')).toBeNull()
  })

  it('lists the copies of a game under its cover and name, and still asks before restoring', async () => {
    configure({ theme: 'studio' })
    const now = Date.now()
    vi.spyOn(saveIpc, 'view').mockResolvedValue(
      saveView([snapshot('s1', now - 60_000), snapshot('s2', now - 3_600_000)]),
    )
    vi.spyOn(cloudIpc, 'view').mockRejectedValue(new Error('offline'))
    vi.spyOn(saveIpc, 'restore').mockResolvedValue('job')
    open('/tv/saves')
    await screen.findByText(/2 copies/)
    expect(document.querySelector('.tv-saves--studio')).not.toBeNull()
    expect(document.querySelector('.tv-saves__head')).toHaveTextContent('SAVES')
    expect(document.querySelector('.tv-saves__head')).toHaveTextContent(
      'B Game 1',
    )
    fireEvent.click(
      document.querySelector<HTMLElement>('[data-snapshot-id="s2"]')!,
    )
    const question = await screen.findByRole('dialog', {
      name: /^Restore .+\?$/,
    })
    expect(saveIpc.restore).not.toHaveBeenCalled()
    fireEvent.click(within(question).getByRole('button', { name: 'Restore' }))
    await waitFor(() => expect(saveIpc.restore).toHaveBeenCalledWith('s2'))
  })

  it('searches with the same keyboard and live results', async () => {
    configure({ theme: 'studio' })
    open('/tv/search')
    const field = await screen.findByRole('region', { name: 'Search' })
    expect(field).toBeVisible()
    expect(document.querySelector('.tv-kb__field')).not.toBeNull()
  })
})

describe('TV Store search (Part 2)', () => {
  const found = (id: string, title: string, extra = {}) => ({
    storeId: 'steam',
    externalId: id,
    title,
    price: null,
    comingSoon: false,
    libraryGameId: null,
    wishlistId: null,
    coverUrl: null,
    headerUrl: 'https://cdn.akamai.steamstatic.com/y.jpg',
    heroUrl: 'https://cdn.akamai.steamstatic.com/z.jpg',
    free: null,
    ...extra,
  })

  async function openStore() {
    configure()
    vi.spyOn(metadataIpc, 'preview').mockRejectedValue('no network in tests')
    vi.spyOn(storeIpc, 'browse').mockResolvedValue({
      offline: false,
      items: [found('1', 'Listed Game')],
    })
    const search = vi.spyOn(storeIpc, 'search').mockResolvedValue({
      offline: false,
      items: [found('7', 'Starfall'), found('8', 'Star Drift')],
    })
    open('/tv/store')
    await screen.findByRole('button', { name: 'Listed Game. View in store' })
    return search
  }

  const type = (text: string) => {
    const keyboard = document.querySelector<HTMLElement>('.tv-kb')!
    for (const letter of text)
      fireEvent.click(
        within(keyboard).getByRole('button', {
          name: new RegExp(`^${letter}$`),
        }),
      )
  }

  it('the Free right now list: A claims on the store’s own page, Y does nothing on an Epic game, an upcoming one is dimmed', async () => {
    const search = await openStore()
    expect(search).not.toHaveBeenCalled()
    const epic = (slug: string, title: string, upcoming: boolean) =>
      found(slug, title, {
        storeId: 'epic',
        free: {
          upcoming,
          startsAt: Date.UTC(2026, 11, 10, 16),
          endsAt: Date.UTC(2026, 11, 17, 16),
        },
      })
    vi.spyOn(storeIpc, 'browse').mockResolvedValue({
      offline: false,
      items: [
        epic('lumen-fall', 'Lumen Fall', false),
        epic('quiet-atlas', 'Quiet Atlas', true),
      ],
    })
    const add = vi.spyOn(storeIpc, 'add').mockResolvedValue('wl-1')
    const opened = vi.spyOn(storeIpc, 'open').mockResolvedValue()
    fireEvent.click(screen.getByRole('tab', { name: 'Free right now' }))
    const claim = await screen.findByRole('button', {
      name: 'Lumen Fall. Claim in store',
    })
    const next = screen.getByRole('button', {
      name: 'Quiet Atlas. View in store',
    })
    expect(next).toHaveAttribute('data-upcoming', 'true')
    act(() => claim.focus())
    act(() => emitAction('favorite'))
    expect(add).not.toHaveBeenCalled()
    fireEvent.click(claim)
    expect(opened).toHaveBeenCalledWith(
      'epic',
      'lumen-fall',
      'Lumen Fall',
      true,
    )
    // A page that opens in the desktop browser says so on the TV (A5).
    expect(await screen.findByText('Opened on the desktop')).toBeVisible()
  })

  it('the top Search button opens the Store keyboard, and two letters search Steam, not the library', async () => {
    const search = await openStore()
    const librarySearches = vi.mocked(libraryIpc.page).mock.calls.length
    fireEvent.click(screen.getByRole('link', { name: 'Search' }))
    const panel = await screen.findByRole('region', {
      name: 'Search the Store',
    })
    // The keyboard has focus and the lists behind it are out of reach.
    await waitFor(() =>
      expect(document.activeElement?.closest('.tv-kb')).not.toBeNull(),
    )
    expect(document.querySelector('.tv-store__grid')).toHaveAttribute('inert')
    type('s')
    expect(within(panel).getByText(/Type two letters or more/)).toBeVisible()
    expect(search).not.toHaveBeenCalled()
    type('t')
    await waitFor(() => expect(search).toHaveBeenCalledWith('st'))
    const results = await within(panel).findByRole('list', { name: 'Games' })
    expect(
      within(results).getByRole('button', { name: 'Starfall. View in store' }),
    ).toBeVisible()
    // The library was not searched.
    expect(
      vi
        .mocked(libraryIpc.page)
        .mock.calls.slice(librarySearches)
        .some((call) => call[3] === 'st'),
    ).toBe(false)
  })

  it('on a result A opens the store page and Y wishlists it; B closes the search and focus goes back', async () => {
    const search = await openStore()
    const add = vi.spyOn(storeIpc, 'add').mockResolvedValue('wl-1')
    const opened = vi.spyOn(storeIpc, 'open').mockResolvedValue()
    const tile = screen.getByRole('button', {
      name: 'Listed Game. View in store',
    })
    act(() => tile.focus())
    act(() => emitAction('search'))
    await screen.findByRole('region', { name: 'Search the Store' })
    type('st')
    await waitFor(() => expect(search).toHaveBeenCalledWith('st'))
    const first = await screen.findByRole('button', {
      name: 'Starfall. View in store',
    })
    act(() => first.focus())
    act(() => emitAction('favorite'))
    await waitFor(() => expect(add).toHaveBeenCalledWith('7', 'Starfall'))
    fireEvent.click(first)
    expect(opened).toHaveBeenCalledWith('steam', '7', 'Starfall', true)
    act(() => emitAction('back'))
    await waitFor(() =>
      expect(
        screen.queryByRole('region', { name: 'Search the Store' }),
      ).toBeNull(),
    )
    expect(document.activeElement).toBe(tile)
    expect(screen.getByRole('region', { name: 'Games' })).not.toHaveAttribute(
      'inert',
    )
  })

  it('the quick menu Search on the Store opens the Store search too', async () => {
    await openStore()
    tvFocus.set(null)
    act(() => emitAction('menu'))
    const menu = await screen.findByRole('dialog', { name: 'Quick menu' })
    fireEvent.click(within(menu).getByRole('button', { name: /^Search/ }))
    expect(
      await screen.findByRole('region', { name: 'Search the Store' }),
    ).toBeVisible()
  })

  it('on the other tabs Search is still the library’s', async () => {
    configure()
    open('/tv/library')
    await screen.findByRole('tablist', { name: 'Filters' })
    act(() => emitAction('search'))
    expect(await screen.findByRole('region', { name: 'Search' })).toBeVisible()
    expect(
      screen.queryByRole('region', { name: 'Search the Store' }),
    ).toBeNull()
  })
})

describe('TV Aurora screens (D44)', () => {
  it('shows collections as fanned cover stacks with the open one as chips', async () => {
    configure({ theme: 'aurora' })
    vi.spyOn(collectionsIpc, 'list').mockResolvedValue([
      { id: 'c1', name: 'Racing', gameCount: 3, createdAt: 0, updatedAt: 0 },
    ])
    open('/tv/collections')
    await waitFor(() =>
      expect(
        document.querySelector('.tv-collections--carousel'),
      ).not.toBeNull(),
    )
    // Favorites and Racing each fan their first three covers.
    await waitFor(() =>
      expect(document.querySelectorAll('.tv-stack__cover')).toHaveLength(6),
    )
    expect(libraryIpc.page).toHaveBeenCalledWith(
      0,
      3,
      'collection:c1',
      '',
      expect.objectContaining({ sort: 'recent' }),
    )
    expect(
      screen.getByRole('button', { name: '+ New collection' }),
    ).toBeVisible()
    await waitFor(() =>
      expect(document.querySelector('.tv-game-chip')).not.toBeNull(),
    )
  })

  it('puts the game art band on top of Saves', async () => {
    configure({ theme: 'aurora' })
    vi.spyOn(saveIpc, 'view').mockResolvedValue(
      saveView([snapshot('s1', Date.now() - 60_000)]),
    )
    open('/tv/saves')
    await screen.findByRole('list', { name: 'Games with saves' })
    await waitFor(() =>
      expect(document.querySelector('.tv-saves__band')).not.toBeNull(),
    )
    expect(document.querySelector('.tv-saves--timeline')).not.toBeNull()
  })
})

describe('TV Aurora game details (D45 AU5, AU6)', () => {
  const achievement = (
    id: string,
    state: 'unlocked' | 'locked',
    extra: Record<string, unknown> = {},
  ) => ({
    id,
    name: `Feat ${id}`,
    description: `Do ${id}`,
    hidden: false,
    state,
    evidenceKind: 'official' as const,
    userCorrected: false,
    unlockedAt: state === 'unlocked' ? Date.UTC(2026, 10, 3) : null,
    globalPercent: 1.8,
    progressCurrent: null,
    progressTarget: null,
    iconPath: null,
    iconLockedPath: null,
    builtinIcon: null,
    grade: null,
    points: null,
    hardcoreUnlockedAt: null,
    badge: null,
    ...extra,
  })
  const withAchievements = () =>
    vi.spyOn(achievementIpc, 'details').mockResolvedValue({
      gameId: 'game-0',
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
      providers: [],
      sync: null,
      total: 3,
      unlocked: 1,
      completionPercent: 33,
      items: [
        achievement('a', 'unlocked'),
        achievement('b', 'locked', { progressCurrent: 31, progressTarget: 50 }),
        achievement('c', 'locked', { hidden: true }),
      ],
      message: '',
    })

  it('shows the rings card, About and saves cards, and LB/RB tabs on the Overview', async () => {
    configure({ theme: 'aurora' })
    withAchievements()
    open('/tv/game/game-0')
    const screenEl = await waitFor(() => {
      const found = document.querySelector('.tv-details--orbit')
      expect(found).not.toBeNull()
      return found as HTMLElement
    })
    expect(screenEl.dataset.tab).toBe('overview')
    const rings = await screen.findByRole('group', { name: 'Progress' })
    expect(within(rings).getByText('33%')).toBeVisible()
    expect(within(rings).getByText('1 of 3')).toBeVisible()
    expect(within(rings).getByText('3 h')).toBeVisible()
    expect(screen.getByText('ABOUT')).toBeVisible()
    expect(screen.getByText('SAVES')).toBeVisible()
    act(() => emitAction('next'))
    await waitFor(() => expect(screenEl.dataset.tab).toBe('achievements'))
    // AU6: the rings card goes; the big ring and two columns come in.
    expect(screen.queryByRole('group', { name: 'Progress' })).toBeNull()
    expect(await screen.findByText('1 / 3')).toBeVisible()
    expect(screen.getByText(/^Unlocked · (3 Nov|Nov 3).*2026$/)).toBeVisible()
    expect(screen.getByText('Hidden achievement')).toBeVisible()
    expect(screen.getByText('Showing 3 of 3')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Locked 2' }))
    expect(await screen.findByText('Showing 2 of 3')).toBeVisible()
    expect(screen.queryByText('Feat a')).toBeNull()
  })

  it.each(['obsidian', 'aurora'])(
    'shows the D7 empty card when the store has no achievements (%s)',
    async (theme) => {
      configure({ theme })
      vi.spyOn(achievementIpc, 'details').mockResolvedValue({
        gameId: 'game-0',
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
        providerId: null,
        providerName: null,
        providerKind: null,
        providers: [],
        sync: null,
        total: 0,
        unlocked: 0,
        completionPercent: null,
        items: [],
        message: '',
      })
      open('/tv/game/game-0?tab=achievements')
      const title = await screen.findByText('No achievements to show')
      const card = title.closest('.tv-empty')!
      expect(card).not.toBeNull()
      expect(card.querySelector('.tv-empty__icon')).not.toBeNull()
      expect(document.querySelector('.tv-list-empty')).toBeNull()
    },
  )

  it('keeps Obsidian TV details as they are', async () => {
    configure()
    withAchievements()
    open('/tv/game/game-0')
    await waitFor(() =>
      expect(document.querySelector('.tv-details')).not.toBeNull(),
    )
    expect(document.querySelector('.tv-details--orbit')).toBeNull()
    expect(document.querySelector('.tv-orbit__rings')).toBeNull()
  })
})

describe('the stored TV layout (C3)', () => {
  it('is never written by changing theme, opening Shadow Mode or visiting its pages', async () => {
    configure({ theme: 'studio' })
    open('/tv')
    await screen.findByRole('navigation', { name: 'Shadow Mode' })
    for (const to of ['/tv/library', '/tv/store', '/tv/saves', '/tv']) {
      act(() => emitAction('next'))
      void to
    }
    expect(couchIpc.save).not.toHaveBeenCalled()
    expect(settings.tvLayout).toBeNull()
    expect(settings.tvLibraryStyle).toBeNull()
  })
})

describe('TV Store and Wishlist (ST1, ST2)', () => {
  const steamItem = (id: string, title: string, extra = {}) => ({
    storeId: 'steam',
    externalId: id,
    title,
    price: null,
    comingSoon: false,
    libraryGameId: null,
    wishlistId: null,
    coverUrl: 'https://cdn.akamai.steamstatic.com/x.jpg',
    headerUrl: 'https://cdn.akamai.steamstatic.com/y.jpg',
    heroUrl: 'https://cdn.akamai.steamstatic.com/z.jpg',
    free: null,
    ...extra,
  })

  it('shows the Store as a grid: A opens the store page, Y adds to the wishlist, LB and RB change the list', async () => {
    configure()
    vi.spyOn(metadataIpc, 'preview').mockRejectedValue('no network in tests')
    vi.spyOn(storeIpc, 'browse').mockResolvedValue({
      offline: false,
      items: [steamItem('1', 'Big Game'), steamItem('2', 'Small Game')],
    })
    const add = vi.spyOn(storeIpc, 'add').mockResolvedValue('wl-1')
    const opened = vi.spyOn(storeIpc, 'open').mockResolvedValue()
    open('/tv/store')
    const first = await screen.findByRole('button', {
      name: 'Big Game. View in store',
    })
    act(() => first.focus())
    act(() => emitAction('favorite'))
    await waitFor(() => expect(add).toHaveBeenCalledWith('1', 'Big Game'))
    fireEvent.click(first)
    expect(opened).toHaveBeenCalledWith('steam', '1', 'Big Game', true)
    act(() => emitAction('next'))
    await waitFor(() => expect(storeIpc.browse).toHaveBeenCalledWith('new'))
  })

  it('Studio shows the Store as ranked rows with the focused game large on the right, and the hints follow the game', async () => {
    configure({ theme: 'studio' })
    vi.spyOn(metadataIpc, 'preview').mockRejectedValue('no network in tests')
    const ends = Date.UTC(2026, 11, 10, 16)
    vi.spyOn(storeIpc, 'browse').mockResolvedValue({
      offline: false,
      items: [
        steamItem('1', 'Big Game', {
          price: {
            currency: 'EUR',
            initial: 2499,
            current: 1999,
            discountPercent: 20,
          },
        }),
        steamItem('lumen-fall', 'Lumen Fall', {
          storeId: 'epic',
          free: { upcoming: false, startsAt: ends - 86_400_000, endsAt: ends },
        }),
      ],
    })
    const add = vi.spyOn(storeIpc, 'add').mockResolvedValue('wl-1')
    const opened = vi.spyOn(storeIpc, 'open').mockResolvedValue()
    open('/tv/store')
    const first = await screen.findByRole('button', {
      name: 'Big Game. View in store',
    })
    expect(document.querySelector('.tv-store--studio')).not.toBeNull()
    expect(screen.getByText('Store · Steam and Epic')).toBeVisible()
    const rows = document.querySelectorAll('.tv-srow')
    expect(rows[0]!.querySelector('.tv-srow__rank')).toHaveTextContent('01')
    expect(rows[1]!.querySelector('.tv-srow__rank')).toHaveTextContent('02')
    // The first game is in the pane, with its sale, and A and Y say what they do.
    const pane = screen.getByRole('complementary', { name: 'Selected game' })
    expect(
      within(pane).getByRole('heading', { name: 'Big Game' }),
    ).toBeVisible()
    expect(within(pane).getByText('On sale now: −20% on Steam.')).toBeVisible()
    const hints = () =>
      within(document.querySelector<HTMLElement>('.tv-hints')!)
    expect(hints().getByText('Store page')).toBeVisible()
    expect(hints().getByText('Wishlist')).toBeVisible()
    act(() => first.focus())
    act(() => emitAction('favorite'))
    await waitFor(() => expect(add).toHaveBeenCalledWith('1', 'Big Game'))
    // On the Epic game the pane says how long it is free, Claim opens Epic, and there is no wishlist.
    const epicRow = screen.getByRole('button', {
      name: 'Lumen Fall. Claim in store',
    })
    act(() => epicRow.focus())
    await waitFor(() =>
      expect(
        within(
          screen.getByRole('complementary', { name: 'Selected game' }),
        ).getByRole('heading', { name: 'Lumen Fall' }),
      ).toBeVisible(),
    )
    expect(hints().getByText('Open in Epic')).toBeVisible()
    expect(hints().queryByText('Wishlist')).toBeNull()
    fireEvent.click(
      within(
        screen.getByRole('complementary', { name: 'Selected game' }),
      ).getByRole('button', { name: 'Claim on Epic ↗' }),
    )
    expect(opened).toHaveBeenCalledWith(
      'epic',
      'lumen-fall',
      'Lumen Fall',
      true,
    )
  })

  it('Studio shows the Wishlist as ranked rows with the focused game on the right and Epic and GOG buttons', async () => {
    configure({ theme: 'studio' })
    vi.spyOn(metadataIpc, 'preview').mockRejectedValue('no network in tests')
    vi.spyOn(storeIpc, 'wishlist').mockResolvedValue({
      offline: false,
      notice: null,
      entries: [
        {
          kind: 'store',
          id: 'wl-1',
          storeId: 'steam',
          externalId: '1',
          gameId: null,
          title: 'Neon Harbor',
          addedAt: Date.now() - 3 * 86_400_000,
          price: {
            currency: 'EUR',
            initial: 2999,
            current: 1949,
            discountPercent: 35,
          },
          coverUrl: null,
          headerUrl: null,
        },
      ],
    })
    const opened = vi.spyOn(storeIpc, 'open').mockResolvedValue()
    open('/tv/wishlist')
    const pane = await screen.findByRole('complementary', {
      name: 'Selected game',
    })
    expect(screen.getByText('1 game · 1 on sale')).toBeVisible()
    expect(screen.getByText('Steam · added 3 days ago')).toBeVisible()
    expect(within(pane).getByText('On sale now: −35% on Steam.')).toBeVisible()
    fireEvent.click(within(pane).getByRole('button', { name: 'Epic' }))
    expect(opened).toHaveBeenCalledWith('epic', null, 'Neon Harbor', true)
    fireEvent.click(within(pane).getByRole('button', { name: 'GOG' }))
    expect(opened).toHaveBeenCalledWith('gog', null, 'Neon Harbor', true)
  })

  it('an empty Wishlist is a centred card that says how to fill it (D2)', async () => {
    configure()
    vi.spyOn(storeIpc, 'wishlist').mockResolvedValue({
      offline: false,
      notice: null,
      entries: [],
    })
    open('/tv/wishlist')
    const card = await screen.findByRole('heading', {
      name: 'Your wishlist is empty',
    })
    expect(card.closest('.tv-empty')).not.toBeNull()
    // No controller here: the keyboard's own key is named, not Y.
    expect(card.closest('.tv-empty')).toHaveTextContent(
      'Press F on a game in the Store to keep it here.',
    )
  })

  it('lists the Wishlist as big rows: Y removes, X changes the sort', async () => {
    configure()
    const entry = (id: string, title: string, current: number | null) => ({
      kind: 'store' as const,
      id,
      storeId: 'steam',
      externalId: id.replace('wl-', ''),
      gameId: null,
      title,
      addedAt: Number(id.replace('wl-', '')),
      price: current
        ? { currency: 'EUR', initial: current, current, discountPercent: 0 }
        : null,
      coverUrl: null,
      headerUrl: null,
    })
    vi.spyOn(storeIpc, 'wishlist').mockResolvedValue({
      offline: false,
      notice: null,
      entries: [entry('wl-1', 'Old One', 500), entry('wl-2', 'New One', null)],
    })
    const remove = vi.spyOn(storeIpc, 'remove').mockResolvedValue()
    open('/tv/wishlist')
    const rows = await screen.findAllByRole('button', {
      name: /View in store$/,
    })
    expect(rows[0]).toHaveAccessibleName('New One. View in store')
    act(() => rows[1]!.focus())
    act(() => emitAction('options'))
    await waitFor(() => expect(screen.getByText('Sort · A to Z')).toBeVisible())
    act(() => emitAction('favorite'))
    await waitFor(() => expect(remove).toHaveBeenCalled())
  })
})

describe('the profile on the TV', () => {
  const profile: ProfileView = {
    name: 'Shadow',
    bio: null,
    rarest: [],
    avatar: {
      kind: 'initials',
      color: 'saves',
      gameId: null,
      artId: null,
      version: 1,
    },
    banner: { kind: 'none', gameId: null, artId: null, version: 1 },
    showcase: [
      {
        gameId: 'game-1',
        title: 'Ashen Gate',
        coverId: null,
        playedMs: 86 * 3_600_000,
        achievementUnlocked: 12,
        achievementTotal: 40,
        achievementSource: 'official',
      },
    ],
    stats: {
      hoursMs: 1240 * 3_600_000,
      games: 211,
      completed: 57,
      achievementsUnlocked: 530,
      achievementsByHand: 0,
    },
  }

  it('the header avatar is the way in: the profile’s round picture, a link to the profile', async () => {
    configure()
    vi.spyOn(profileIpc, 'get').mockResolvedValue(profile)
    open('/tv/library')
    const link = await screen.findByRole('link', {
      name: 'Shadow, your profile',
    })
    expect(link).toHaveAttribute('href', '/tv/profile')
    expect(link).toHaveClass('tv-avatar')
    const picture = link.querySelector('.sh-avatar')!
    expect(picture).toHaveClass('sh-avatar--saves')
    expect(picture).toHaveTextContent('S')
    expect(document.querySelectorAll('.tv-avatar')).toHaveLength(1)
    // It takes the pad's focus like any other header control.
    act(() => link.focus())
    expect(link).toHaveFocus()
  })

  it('shows the banner, name, numbers and pinned games, each pinned game a focusable link', async () => {
    configure()
    vi.spyOn(profileIpc, 'get').mockResolvedValue(profile)
    open('/tv/profile')
    expect(await screen.findByRole('heading', { name: 'Shadow' })).toBeVisible()
    const numbers = screen.getByRole('list', { name: 'Your numbers' })
    expect(within(numbers).getByText('1,240 h')).toBeVisible()
    expect(within(numbers).getByText('530')).toBeVisible()
    const game = screen.getByRole('link', { name: /Ashen Gate/ })
    expect(game).toHaveAttribute('href', '/tv/game/game-1')
    expect(game).toHaveAttribute('data-focus-default')
    expect(within(game).getByText('12 of 40 achievements')).toBeVisible()
    // No tab claims to be the current page, and the header avatar says where the person is.
    const nav = screen.getByRole('navigation', { name: 'Shadow Mode' })
    expect(
      within(nav).queryAllByRole('link', { current: 'page' }),
    ).toHaveLength(0)
    expect(
      screen.getByRole('link', { name: 'Shadow, your profile' }),
    ).toHaveAttribute('aria-current', 'page')
  })

  it('with nothing pinned it says so, and still has one thing for the pad to land on', async () => {
    configure()
    vi.spyOn(profileIpc, 'get').mockResolvedValue({
      ...profile,
      showcase: [],
    })
    open('/tv/profile')
    const note = await screen.findByText(/Pin up to three games on the desktop/)
    expect(note).toHaveAttribute('data-focus-default')
    expect(note).toHaveAttribute('tabindex', '0')
  })
})
