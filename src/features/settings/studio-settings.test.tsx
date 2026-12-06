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
import { appearanceIpc, fallbackAppearance } from '@/lib/appearance-ipc'
import { diagnosticIpc, sourceIpc, steamSettingsIpc } from '@/lib/ipc'
import { defaultUiPreferences, uiIpc } from '@/lib/ui-ipc'

function configure(theme: 'studio' | 'obsidian') {
  const updates: unknown[] = []
  vi.spyOn(appearanceIpc, 'state').mockResolvedValue({
    ...fallbackAppearance,
    activeThemeId: theme,
    resolvedThemeId: theme,
    libraryLayout: 'detailed_list',
  })
  vi.spyOn(appearanceIpc, 'update').mockImplementation(async (update) => {
    updates.push(update)
    return {
      ...fallbackAppearance,
      activeThemeId: update.themeId,
      resolvedThemeId: update.themeId,
      libraryLayout: update.libraryLayout,
    }
  })
  const saved: unknown[] = []
  vi.spyOn(uiIpc, 'get').mockResolvedValue(defaultUiPreferences)
  vi.spyOn(uiIpc, 'save').mockImplementation(async (preferences) => {
    saved.push(preferences)
    return preferences
  })
  vi.spyOn(sourceIpc, 'descriptors').mockResolvedValue([])
  vi.spyOn(sourceIpc, 'statuses').mockResolvedValue([])
  vi.spyOn(steamSettingsIpc, 'status').mockResolvedValue({
    state: 'unconfigured',
    steamId: null,
    message: null,
  })
  vi.spyOn(diagnosticIpc, 'page').mockResolvedValue({
    entries: [],
    nextCursor: null,
    malformedEntriesSkipped: 0,
  })
  return { updates, saved }
}

const open = () =>
  render(
    <App
      history={createMemoryHistory({
        initialEntries: ['/settings?page=appearance'],
      })}
    />,
  )

afterEach(() => vi.restoreAllMocks())

describe('Studio in Settings › Appearance (ST8)', () => {
  it('adds Library view, Sidebar and Player bar rows only for Studio', async () => {
    configure('obsidian')
    const { unmount } = open()
    await screen.findByRole('heading', { level: 1, name: 'Appearance' })
    expect(
      screen.queryByRole('radiogroup', { name: 'Library view' }),
    ).toBeNull()
    unmount()
    vi.restoreAllMocks()

    const { updates, saved } = configure('studio')
    open()
    const view = await screen.findByRole('radiogroup', { name: 'Library view' })
    expect(within(view).getByRole('radio', { name: 'Tracks' })).toHaveAttribute(
      'aria-checked',
      'true',
    )
    fireEvent.click(within(view).getByRole('radio', { name: 'Grid' }))
    await waitFor(() =>
      expect(updates).toContainEqual(
        expect.objectContaining({
          themeId: 'studio',
          libraryLayout: 'cover_grid',
        }),
      ),
    )
    const sidebar = screen.getByRole('radiogroup', { name: 'Sidebar' })
    fireEvent.click(within(sidebar).getByRole('radio', { name: 'Pinned open' }))
    await waitFor(() =>
      expect(saved).toContainEqual(
        expect.objectContaining({ sidebarPinned: true }),
      ),
    )
    fireEvent.click(screen.getByRole('switch', { name: 'Player bar' }))
    await waitFor(() =>
      expect(saved).toContainEqual(
        expect.objectContaining({ playerBar: false }),
      ),
    )
  })

  it('choosing Studio keeps the library as it is: the cover grid stays the grid (D59)', async () => {
    const { updates } = configure('obsidian')
    vi.spyOn(appearanceIpc, 'state').mockResolvedValue({
      ...fallbackAppearance,
      libraryLayout: 'cover_grid',
    })
    open()
    const themes = await screen.findByRole('radiogroup', { name: 'Theme' })
    fireEvent.click(within(themes).getByRole('radio', { name: /Studio/ }))
    await waitFor(() =>
      expect(updates).toContainEqual(
        expect.objectContaining({
          themeId: 'studio',
          libraryLayout: 'cover_grid',
        }),
      ),
    )
    expect(updates).not.toContainEqual(
      expect.objectContaining({ libraryLayout: 'detailed_list' }),
    )
  })

  it('a person’s own Tracks choice is still remembered (it is saved as the layout)', async () => {
    const { updates } = configure('studio')
    vi.spyOn(appearanceIpc, 'state').mockResolvedValue({
      ...fallbackAppearance,
      activeThemeId: 'studio',
      resolvedThemeId: 'studio',
      libraryLayout: 'cover_grid',
    })
    open()
    const view = await screen.findByRole('radiogroup', { name: 'Library view' })
    fireEvent.click(within(view).getByRole('radio', { name: 'Tracks' }))
    await waitFor(() =>
      expect(updates).toContainEqual(
        expect.objectContaining({
          themeId: 'studio',
          libraryLayout: 'detailed_list',
        }),
      ),
    )
  })
})
