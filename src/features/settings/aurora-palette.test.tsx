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
import { defaultUiPreferences, uiIpc, type UiPreferences } from '@/lib/ui-ipc'

function configure(theme: string, preferences: Partial<UiPreferences> = {}) {
  vi.spyOn(appearanceIpc, 'state').mockResolvedValue({
    ...fallbackAppearance,
    activeThemeId: theme,
    resolvedThemeId: theme,
  })
  const saved: UiPreferences[] = []
  vi.spyOn(uiIpc, 'get').mockResolvedValue({
    ...defaultUiPreferences,
    ...preferences,
  })
  vi.spyOn(uiIpc, 'save').mockImplementation(async (next) => {
    saved.push(next)
    return next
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
  return saved
}

const open = () =>
  render(
    <App
      history={createMemoryHistory({
        initialEntries: ['/settings?page=appearance'],
      })}
    />,
  )

afterEach(() => {
  vi.restoreAllMocks()
  delete document.documentElement.dataset.palette
})

describe('Aurora Graphite and Silver (D61)', () => {
  it('offers the palette only under Aurora, Graphite chosen for everyone who had Aurora', async () => {
    configure('obsidian')
    const first = open()
    await screen.findByRole('heading', { level: 1, name: 'Appearance' })
    expect(
      screen.queryByRole('radiogroup', { name: 'Aurora palette' }),
    ).toBeNull()
    first.unmount()
    vi.restoreAllMocks()

    configure('aurora')
    open()
    const palette = await screen.findByRole('radiogroup', {
      name: 'Aurora palette',
    })
    expect(
      within(palette).getByRole('radio', { name: 'Graphite' }),
    ).toHaveAttribute('aria-checked', 'true')
    expect(document.documentElement.dataset.palette).toBe('graphite')
    expect(document.documentElement.style.colorScheme).toBe('dark')
  })

  it('Silver saves the choice, turns the page light at once and leaves other themes alone', async () => {
    const saved = configure('aurora')
    open()
    const palette = await screen.findByRole('radiogroup', {
      name: 'Aurora palette',
    })
    fireEvent.click(within(palette).getByRole('radio', { name: 'Silver' }))
    await waitFor(() =>
      expect(saved).toContainEqual(
        expect.objectContaining({ auroraPalette: 'silver' }),
      ),
    )
    await waitFor(() =>
      expect(document.documentElement.dataset.palette).toBe('silver'),
    )
    expect(document.documentElement.style.colorScheme).toBe('light')
  })

  it('applies a stored Silver on start, and only for Aurora', async () => {
    configure('aurora', { auroraPalette: 'silver' })
    const first = open()
    await waitFor(() =>
      expect(document.documentElement.dataset.palette).toBe('silver'),
    )
    first.unmount()
    vi.restoreAllMocks()

    configure('studio', { auroraPalette: 'silver' })
    open()
    await screen.findByRole('heading', { level: 1, name: 'Appearance' })
    await waitFor(() =>
      expect(document.documentElement.dataset.theme).toBe('studio'),
    )
    expect(document.documentElement.dataset.palette).toBeUndefined()
    expect(document.documentElement.style.colorScheme).toBe('dark')
  })
})
