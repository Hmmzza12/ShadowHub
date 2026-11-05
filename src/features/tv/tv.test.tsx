import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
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
import { libraryIpc, playIpc, type LibraryItem } from '@/lib/ipc'
import { metadataIpc } from '@/lib/metadata-ipc'
import { windowIpc } from '@/lib/window-ipc'
import { configureRumble, pulse } from './rumble'
import { jumpIndex } from './tv-data'
import { TvHints } from './tv-hints'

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
  settings = { ...defaultCouchSettings, ...options.settings }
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
}

function open(path = '/tv') {
  return render(
    <App history={createMemoryHistory({ initialEntries: [path] })} />,
  )
}

beforeEach(() => vi.restoreAllMocks())
afterEach(() => vi.useRealTimers())

describe('TV shell', () => {
  it('opens old Couch mode links in TV mode, with tabs, clock and the saves badge', async () => {
    configure()
    open('/couch')
    const nav = await screen.findByRole('navigation', { name: 'TV' })
    expect(
      within(nav)
        .getAllByRole('link')
        .map((link) => link.textContent),
    ).toEqual(['Home', 'Library', 'Collections', 'Saves'])
    expect(within(nav).getByRole('link', { name: 'Home' })).toHaveAttribute(
      'aria-current',
      'page',
    )
    expect(screen.getByText('Saves safe')).toBeVisible()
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

  it('shows landscape rows on Aurora, one row per filter', async () => {
    configure({ theme: 'aurora' })
    open('/tv/library')
    expect(await screen.findByText('All games')).toBeVisible()
    expect(await screen.findByText('Recently played')).toBeVisible()
    await waitFor(() =>
      expect(document.querySelectorAll('.tv-landscape').length).toBeGreaterThan(
        0,
      ),
    )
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
  it('≡ opens the quick menu with the game and TV mode items', async () => {
    configure()
    open()
    await screen.findByText('Continue playing')
    act(() => emitAction('menu'))
    const menu = await screen.findByRole('dialog', { name: 'Quick menu' })
    expect(
      within(menu).getByRole('button', { name: /Home layout/ }),
    ).toBeVisible()
    expect(
      within(menu).getByRole('button', { name: /Back to desktop mode/ }),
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
      within(power).getByRole('button', { name: /Exit TV mode/ }),
    ).toBeVisible()
    fireEvent.click(within(power).getByRole('button', { name: /Restart PC/ }))
    const confirm = await screen.findByRole('dialog', { name: 'Restart PC' })
    // The safe choice takes focus first.
    await waitFor(() =>
      expect(
        within(confirm).getByRole('button', { name: /Cancel/ }),
      ).toHaveFocus(),
    )
    expect(windowIpc.power).not.toHaveBeenCalled()
    fireEvent.click(within(confirm).getByRole('button', { name: 'Restart PC' }))
    await waitFor(() => expect(windowIpc.power).toHaveBeenCalledWith('restart'))
  })

  it('Exit TV mode in the power menu returns to the desktop', async () => {
    configure()
    open()
    await screen.findByText('Continue playing')
    fireEvent.keyDown(window, { key: 'm' })
    const power = await screen.findByRole(
      'dialog',
      { name: 'Power' },
      { timeout: 2000 },
    )
    fireEvent.click(within(power).getByRole('button', { name: /Exit TV mode/ }))
    await waitFor(() => expect(couchIpc.fullscreen).toHaveBeenCalledWith(false))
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
      </ControllerContext.Provider>,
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
    expect(view.container.textContent).not.toContain('Favorite')
  })
})

describe('rumble', () => {
  it('rumbles only when allowed, never while a game runs', () => {
    const playEffect = vi.fn(() => Promise.resolve())
    vi.stubGlobal('navigator', {
      ...navigator,
      getGamepads: () => [{ vibrationActuator: { playEffect } }],
    })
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
