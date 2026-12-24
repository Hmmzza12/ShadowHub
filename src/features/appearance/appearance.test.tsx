import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ControllerContext } from '@/features/controller/controller-context'
import { AppearancePage } from '@/features/settings/appearance-page'
import {
  appearanceIpc,
  builtInThemes,
  fallbackAppearance,
  type AppearanceState,
} from '@/lib/appearance-ipc'
import { defaultCouchSettings, type CouchSettings } from '@/lib/couch-ipc'
import { defaultUiPreferences, uiIpc, type UiPreferences } from '@/lib/ui-ipc'
import { AppearanceProvider } from './appearance-provider'
import { applyAppearance } from './appearance-context'

function state(changes: Partial<AppearanceState> = {}): AppearanceState {
  return { ...fallbackAppearance, ...changes }
}

function renderSettings(
  initial = state({ themes: [...builtInThemes].reverse() }),
  options: { ui?: Partial<UiPreferences>; couch?: Partial<CouchSettings> } = {},
) {
  vi.spyOn(appearanceIpc, 'state').mockResolvedValue(initial)
  vi.spyOn(uiIpc, 'get').mockResolvedValue({
    ...defaultUiPreferences,
    ...options.ui,
  })
  const saveUi = vi
    .spyOn(uiIpc, 'save')
    .mockImplementation(async (next) => next)
  const saveCouch = vi.fn<(settings: CouchSettings) => Promise<void>>(
    async () => {},
  )
  vi.spyOn(appearanceIpc, 'update').mockImplementation(async (update) =>
    state({
      ...initial,
      activeThemeId: update.themeId,
      resolvedThemeId: update.themeId,
      libraryLayout: update.libraryLayout,
      tileSize: update.tileSize,
      reduceMotion: update.reduceMotion,
    }),
  )
  vi.spyOn(appearanceIpc, 'restoreDefaults').mockResolvedValue(state())
  vi.spyOn(appearanceIpc, 'importTheme').mockResolvedValue(initial)
  vi.spyOn(appearanceIpc, 'removeTheme').mockResolvedValue(state())
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <ControllerContext.Provider
        value={{
          settings: { ...defaultCouchSettings, ...options.couch },
          pads: [],
          active: null,
          select: () => {},
          save: saveCouch,
          available: false,
        }}
      >
        <AppearanceProvider>
          <AppearancePage />
        </AppearanceProvider>
      </ControllerContext.Provider>
    </QueryClientProvider>,
  )
  return { saveUi, saveCouch }
}

describe('appearance management', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    applyAppearance(fallbackAppearance)
  })

  it('hot-swaps the theme from its card without refetching persistent state', async () => {
    renderSettings()
    const themes = await screen.findByRole('radiogroup', { name: 'Theme' })
    // Obsidian first, as on the board, whatever order the backend lists them in.
    expect(
      within(themes)
        .getAllByRole('radio')
        .map((radio) => radio.querySelector('.sh-set-card__name')?.textContent),
    ).toEqual(['Obsidian', 'Aurora', 'Studio', 'Glass'])
    const obsidian = within(themes).getByRole('radio', { name: /Obsidian/ })
    expect(obsidian).toHaveAttribute('aria-checked', 'true')
    expect(obsidian).toHaveTextContent('IN USE')
    expect(obsidian).toHaveTextContent('Near-black, lime and ice · default')
    fireEvent.click(within(themes).getByRole('radio', { name: /Aurora/ }))
    await waitFor(() =>
      expect(document.documentElement.dataset.theme).toBe('aurora'),
    )
    expect(appearanceIpc.update).toHaveBeenCalledWith(
      expect.objectContaining({ themeId: 'aurora' }),
      expect.anything(),
    )
    expect(appearanceIpc.state).toHaveBeenCalledOnce()
    // The TV rows name the new theme's own defaults (D44, A-E1).
    expect(
      await screen.findByText(/Aurora starts with Rows; any layout works/),
    ).toBeVisible()
    expect(
      screen.getByText(/Aurora starts with Landscape rows\./),
    ).toBeVisible()
  })

  it('applies only backend-approved custom tokens and explicit reduced motion', () => {
    applyAppearance(
      state({
        activeThemeId: 'custom-safe',
        resolvedThemeId: 'custom-safe',
        reduceMotion: true,
        themes: [
          ...builtInThemes,
          {
            ...builtInThemes[0]!,
            id: 'custom-safe',
            name: 'Custom Safe',
            builtin: false,
            tokens: { '--sh-accent': '#12b886' },
          },
        ],
      }),
    )
    const root = document.documentElement
    expect(root.dataset.theme).toBe('custom-safe')
    expect(root.dataset.reduceMotion).toBe('true')
    expect(root.style.getPropertyValue('--sh-accent')).toBe('#12b886')
    applyAppearance(fallbackAppearance)
    expect(root.style.getPropertyValue('--sh-accent')).toBe('')
  })

  it('requires confirmation to remove a custom theme and protects built-ins', async () => {
    const custom = {
      ...builtInThemes[0]!,
      id: 'custom-safe',
      name: 'Custom Safe',
      builtin: false,
    }
    renderSettings(
      state({
        activeThemeId: custom.id,
        resolvedThemeId: custom.id,
        themes: [...builtInThemes, custom],
      }),
    )
    fireEvent.click(
      await screen.findByRole('button', { name: 'Import a custom theme…' }),
    )
    const dialog = await screen.findByRole('dialog', { name: 'Custom themes' })
    const list = within(dialog).getByRole('list', {
      name: 'Installed custom themes',
    })
    // Built-in themes are never listed for removal.
    expect(within(list).getAllByRole('listitem')).toHaveLength(1)
    fireEvent.click(within(list).getByRole('button', { name: 'Remove…' }))
    const question = await screen.findByRole('dialog', {
      name: 'Remove Custom Safe?',
    })
    expect(appearanceIpc.removeTheme).not.toHaveBeenCalled()
    fireEvent.click(within(question).getByRole('button', { name: 'Remove' }))
    await waitFor(() =>
      expect(appearanceIpc.removeTheme).toHaveBeenCalledWith(
        'custom-safe',
        expect.anything(),
      ),
    )
  })

  it('reduce motion: Follow Windows, On and Off write the right settings', async () => {
    // D70: the real default is Off (full motion). The tests' own default is Follow Windows (see setup.ts).
    const real =
      await vi.importActual<typeof import('@/lib/ui-ipc')>('@/lib/ui-ipc')
    expect(real.defaultUiPreferences.motionIgnoreSystem).toBe(true)
    const { saveUi } = renderSettings(undefined, {
      ui: { motionIgnoreSystem: true },
    })
    const motion = await screen.findByRole('radiogroup', {
      name: 'Reduce motion',
    })
    await waitFor(() =>
      expect(
        within(motion).getByRole('radio', { name: 'Off' }),
      ).toHaveAttribute('aria-checked', 'true'),
    )
    expect(
      screen.getByText(/Off, the default, plays every animation/),
    ).toBeVisible()
    fireEvent.click(
      within(motion).getByRole('radio', { name: 'Follow Windows' }),
    )
    await waitFor(() =>
      expect(saveUi).toHaveBeenLastCalledWith(
        expect.objectContaining({ motionIgnoreSystem: false }),
        expect.anything(),
      ),
    )
    expect(appearanceIpc.update).not.toHaveBeenCalled()
    expect(
      within(motion).getByRole('radio', { name: 'Follow Windows' }),
    ).toHaveAttribute('aria-checked', 'true')
    // On is the synced reduce-motion setting.
    fireEvent.click(within(motion).getByRole('radio', { name: 'On' }))
    await waitFor(() =>
      expect(appearanceIpc.update).toHaveBeenCalledWith(
        expect.objectContaining({ reduceMotion: true }),
        expect.anything(),
      ),
    )
    // Back to Off: the PC's own setting again, and the synced one is turned off with it.
    fireEvent.click(within(motion).getByRole('radio', { name: 'Off' }))
    await waitFor(() =>
      expect(saveUi).toHaveBeenLastCalledWith(
        expect.objectContaining({ motionIgnoreSystem: true }),
        expect.anything(),
      ),
    )
    await waitFor(() =>
      expect(appearanceIpc.update).toHaveBeenLastCalledWith(
        expect.objectContaining({ reduceMotion: false }),
        expect.anything(),
      ),
    )
    // Off plays every animation even though Windows asks for less motion.
    await waitFor(() =>
      expect(document.documentElement.dataset.motion).toBe('on'),
    )
  })

  it('switches say their state and save performance mode and open details first', async () => {
    const { saveUi } = renderSettings()
    const performance = await screen.findByRole('switch', {
      name: 'Performance mode',
    })
    expect(performance).toHaveAttribute('aria-checked', 'false')
    expect(performance).toHaveTextContent('Off')
    fireEvent.click(performance)
    await waitFor(() =>
      expect(saveUi).toHaveBeenLastCalledWith(
        expect.objectContaining({ performanceMode: true }),
        expect.anything(),
      ),
    )
    expect(performance).toHaveTextContent('On')
    await waitFor(() =>
      expect(document.documentElement.dataset.performance).toBe('on'),
    )
    const details = screen.getByRole('switch', { name: 'Open details first' })
    expect(details).toHaveAttribute('aria-checked', 'true')
    fireEvent.click(details)
    await waitFor(() =>
      expect(saveUi).toHaveBeenLastCalledWith(
        expect.objectContaining({ openDetailsFirst: false }),
        expect.anything(),
      ),
    )
  })

  it('Restore defaults brings the Detailed library back too', async () => {
    const { saveUi } = renderSettings(state(), {
      ui: { libraryTiles: 'clean', soundVolume: 25 },
    })
    const tiles = await screen.findByRole('radiogroup', {
      name: 'Library tiles',
    })
    await waitFor(() =>
      expect(within(tiles).getByRole('radio', { name: 'Clean' })).toBeChecked(),
    )
    expect(
      screen.getByText(
        'Obsidian, the cover grid with Detailed covers, and the standard cover size.',
      ),
    ).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Restore defaults' }))
    await waitFor(() =>
      expect(
        within(tiles).getByRole('radio', { name: 'Detailed' }),
      ).toBeChecked(),
    )
    expect(appearanceIpc.restoreDefaults).toHaveBeenCalledOnce()
    // Only the tiles: the other preferences of this PC stay.
    expect(saveUi).toHaveBeenCalledExactlyOnceWith(
      { ...defaultUiPreferences, libraryTiles: 'detailed', soundVolume: 25 },
      expect.anything(),
    )
  })

  it('puts a switch back and says so when saving fails', async () => {
    const { saveUi } = renderSettings()
    saveUi.mockRejectedValueOnce('Settings could not be saved.')
    const performance = await screen.findByRole('switch', {
      name: 'Performance mode',
    })
    fireEvent.click(performance)
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Settings could not be saved.',
    )
    expect(performance).toHaveAttribute('aria-checked', 'false')
  })

  it('picks the TV Home layout and Library style, marking the theme default', async () => {
    const { saveCouch } = renderSettings()
    const layouts = await screen.findByRole('radiogroup', {
      name: 'Home layout',
    })
    expect(
      within(layouts)
        .getAllByRole('radio')
        .map((radio) => radio.textContent),
    ).toEqual(['Spotlightdefault', 'Rows', 'Inspector', 'Shelf', 'Wall'])
    expect(
      within(layouts).getByRole('radio', { name: /Spotlight/ }),
    ).toHaveAttribute('aria-checked', 'true')
    fireEvent.click(within(layouts).getByRole('radio', { name: 'Shelf' }))
    expect(saveCouch).toHaveBeenLastCalledWith(
      expect.objectContaining({ tvLayout: 'shelf' }),
    )
    // Arrow keys move the choice.
    fireEvent.keyDown(layouts, { key: 'ArrowRight' })
    expect(saveCouch).toHaveBeenLastCalledWith(
      expect.objectContaining({ tvLayout: 'rows' }),
    )
    fireEvent.click(screen.getByRole('radio', { name: 'Landscape rows' }))
    expect(saveCouch).toHaveBeenLastCalledWith(
      expect.objectContaining({ tvLibraryStyle: 'landscape' }),
    )
  })

  it('lists Glass as the fourth theme and keeps its options out of the other themes', async () => {
    renderSettings()
    const themes = await screen.findByRole('radiogroup', { name: 'Theme' })
    expect(
      within(themes)
        .getAllByRole('radio')
        .map((card) => card.querySelector('.sh-set-card__name')?.textContent),
    ).toEqual(['Obsidian', 'Aurora', 'Studio', 'Glass'])
    expect(
      screen.queryByRole('radiogroup', { name: 'Glass background' }),
    ).toBeNull()
  })

  it('Glass: the background and its strength are chosen and stored; Shadow Mode and performance mode say what they do', async () => {
    const { saveUi } = renderSettings(
      state({
        themes: builtInThemes,
        activeThemeId: 'glass',
        resolvedThemeId: 'glass',
      }),
    )
    const background = await screen.findByRole('radiogroup', {
      name: 'Glass background',
    })
    expect(
      within(background).getByRole('radio', { name: 'Game art' }),
    ).toHaveAttribute('aria-checked', 'true')
    fireEvent.click(
      within(background).getByRole('radio', { name: 'My desktop' }),
    )
    await waitFor(() =>
      expect(saveUi).toHaveBeenLastCalledWith(
        expect.objectContaining({ glassBackground: 'desktop' }),
        expect.anything(),
      ),
    )
    const strength = screen.getByRole('radiogroup', { name: 'Glass strength' })
    expect(
      within(strength).getByRole('radio', { name: 'Calm' }),
    ).toHaveAttribute('aria-checked', 'true')
    fireEvent.click(within(strength).getByRole('radio', { name: 'Strong' }))
    await waitFor(() =>
      expect(saveUi).toHaveBeenLastCalledWith(
        expect.objectContaining({ glassStrength: 'strong' }),
        expect.anything(),
      ),
    )
    expect(
      screen.getByText(
        /Shadow Mode is full screen, so it always uses the game’s art/,
      ),
    ).toBeVisible()
    expect(screen.getByText('Follows Performance mode')).toBeVisible()
    expect(
      screen.getByText(/shows your wallpaper through the window/),
    ).toBeVisible()
  })

  it('Reduce motion says what Windows is doing right now, in both states', async () => {
    // The test setup has Windows asking for less motion: animations are off in Windows.
    const first = renderSettings()
    expect(
      await screen.findByText(/Follow Windows · animations are off in Windows/),
    ).toBeVisible()
    expect(
      screen.getByText(/“Off” plays animations even when Windows has them off/),
    ).toBeVisible()
    cleanup()
    vi.restoreAllMocks()
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: false,
      media: query,
      addEventListener() {},
      removeEventListener() {},
    }))
    renderSettings()
    expect(
      await screen.findByText(/Follow Windows · animations are on in Windows/),
    ).toBeVisible()
    void first
  })

  it('ships the four built-in themes, colour and radius only', () => {
    expect(builtInThemes.map(({ id, name, tokens }) => ({ id, name, tokens })))
      .toMatchInlineSnapshot(`
      [
        {
          "id": "obsidian",
          "name": "Obsidian",
          "tokens": {},
        },
        {
          "id": "aurora",
          "name": "Aurora",
          "tokens": {},
        },
        {
          "id": "studio",
          "name": "Studio",
          "tokens": {},
        },
        {
          "id": "glass",
          "name": "Glass",
          "tokens": {},
        },
      ]
    `)
    applyAppearance(fallbackAppearance)
    const root = document.documentElement
    expect(root.dataset.theme).toBe('obsidian')
    expect(root.dataset.themeNavigation).toBeUndefined()
    expect(root.dataset.themeDensity).toBeUndefined()
    expect(root.style.colorScheme).toBe('dark')
  })

  it('derives the Batch B tokens from a custom theme and clears them on a built-in theme', () => {
    const root = document.documentElement
    const custom = {
      ...builtInThemes[0]!,
      id: 'custom-safe',
      name: 'Custom',
      builtin: false,
      tokens: { '--sh-problems': '#ff0000', '--sh-radius-dialog': '8px' },
    }
    applyAppearance(
      state({
        activeThemeId: 'custom-safe',
        resolvedThemeId: 'custom-safe',
        themes: [...builtInThemes, custom],
      }),
    )
    expect(root.style.getPropertyValue('--sh-problems-surface')).toBe(
      'color-mix(in srgb, var(--sh-problems) 10%, var(--sh-background))',
    )
    expect(root.style.getPropertyValue('--sh-on-problems')).toBe(
      'var(--sh-background)',
    )
    // A token the theme sets itself wins over the derived one.
    expect(root.style.getPropertyValue('--sh-radius-dialog')).toBe('8px')

    applyAppearance(fallbackAppearance)
    expect(root.style.getPropertyValue('--sh-problems-surface')).toBe('')
    expect(root.style.getPropertyValue('--sh-radius-dialog')).toBe('')
  })
})
