import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  appearanceIpc,
  builtInThemes,
  fallbackAppearance,
  type AppearanceState,
} from '@/lib/appearance-ipc'
import { AppearanceProvider } from './appearance-provider'
import { AppearanceSettings } from './appearance-settings'
import { applyAppearance } from './appearance-context'

function state(changes: Partial<AppearanceState> = {}): AppearanceState {
  return { ...fallbackAppearance, ...changes }
}

function renderSettings(initial = state()) {
  vi.spyOn(appearanceIpc, 'state').mockResolvedValue(initial)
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
  return render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <AppearanceProvider>
        <AppearanceSettings />
      </AppearanceProvider>
    </QueryClientProvider>,
  )
}

describe('appearance management', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    applyAppearance(fallbackAppearance)
  })

  it('hot-swaps theme and layout without refetching persistent state', async () => {
    renderSettings()
    fireEvent.click(await screen.findByRole('radio', { name: /Aurora/ }))
    await waitFor(() =>
      expect(document.documentElement.dataset.theme).toBe('aurora'),
    )
    expect(appearanceIpc.update).toHaveBeenCalledWith(
      expect.objectContaining({ themeId: 'aurora' }),
      expect.anything(),
    )
    expect(appearanceIpc.state).toHaveBeenCalledOnce()

    fireEvent.click(screen.getByRole('radio', { name: /Detailed list/ }))
    await waitFor(() =>
      expect(document.documentElement.dataset.libraryLayout).toBe(
        'detailed_list',
      ),
    )
    expect(appearanceIpc.state).toHaveBeenCalledOnce()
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
    expect(
      await screen.findByRole('button', { name: 'Remove Custom Safe' }),
    ).toBeEnabled()
    expect(
      screen.queryByRole('button', { name: 'Remove Shadow Dark' }),
    ).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Remove Custom Safe' }))
    expect(appearanceIpc.removeTheme).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Confirm removal' }))
    await waitFor(() =>
      expect(appearanceIpc.removeTheme).toHaveBeenCalledWith(
        'custom-safe',
        expect.anything(),
      ),
    )
  })

  it('ships the two launch themes, colour and radius only', () => {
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
