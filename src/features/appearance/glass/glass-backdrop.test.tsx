import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  appearanceIpc,
  builtInThemes,
  fallbackAppearance,
} from '@/lib/appearance-ipc'
import { playIpc } from '@/lib/ipc'
import { metadataIpc } from '@/lib/metadata-ipc'
import { defaultUiPreferences, uiIpc, type UiPreferences } from '@/lib/ui-ipc'
import { windowIpc } from '@/lib/window-ipc'
import { resetWindowBackdrop } from './window-backdrop'
import { AppearanceProvider } from '../appearance-provider'
import { GlassBackdrop } from './glass-backdrop'

const glass = {
  ...fallbackAppearance,
  themes: builtInThemes,
  activeThemeId: 'glass',
  resolvedThemeId: 'glass',
}

function show(
  options: {
    ui?: Partial<UiPreferences>
    tv?: boolean
    theme?: 'glass' | 'obsidian'
    running?: boolean
    mica?: boolean
  } = {},
) {
  vi.spyOn(appearanceIpc, 'state').mockResolvedValue(
    options.theme === 'obsidian'
      ? { ...glass, activeThemeId: 'obsidian', resolvedThemeId: 'obsidian' }
      : glass,
  )
  vi.spyOn(uiIpc, 'get').mockResolvedValue({
    ...defaultUiPreferences,
    ...options.ui,
  })
  vi.spyOn(playIpc, 'statuses').mockResolvedValue(
    options.running
      ? [{ id: 'r', gameId: 'g', state: 'running', startedAt: 1 } as never]
      : [],
  )
  vi.spyOn(metadataIpc, 'details').mockRejectedValue('none')
  const backdrop = vi
    .spyOn(windowIpc, 'setBackdrop')
    .mockResolvedValue(options.mica ?? false)
  vi.spyOn(windowIpc, 'wallpaperTint').mockResolvedValue('#223344')
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <AppearanceProvider>
        <GlassBackdrop tv={options.tv} />
      </AppearanceProvider>
    </QueryClientProvider>,
  )
  return backdrop
}

const root = () => document.documentElement

describe('the Glass backdrop (D65)', () => {
  afterEach(() => {
    resetWindowBackdrop()
    vi.restoreAllMocks()
    delete root().dataset.glass
    delete root().dataset.glassStrength
  })

  it('draws the game’s art by default, Calm, with the slate backdrop while a game has no art', async () => {
    const backdrop = show()
    await waitFor(() => expect(root().dataset.glass).toBe('art'))
    expect(root().dataset.glassStrength).toBe('calm')
    expect(document.querySelector('.sh-glass')).toHaveAttribute(
      'data-mode',
      'art',
    )
    expect(document.querySelectorAll('.sh-glass__layer')).toHaveLength(0)
    // Windows is not asked for anything it is not needed for.
    expect(backdrop).not.toHaveBeenCalled()
  })

  it('follows the strength that was chosen', async () => {
    show({ ui: { glassStrength: 'strong' } })
    await waitFor(() => expect(root().dataset.glassStrength).toBe('strong'))
  })

  it.each([
    ['performance mode', { ui: { performanceMode: true } }],
    ['a running game', { running: true }],
  ])('turns into solid panels in %s', async (_name, options) => {
    show(options)
    await waitFor(() => expect(root().dataset.glass).toBe('solid'))
    expect(document.querySelectorAll('.sh-glass__layer')).toHaveLength(0)
  })

  it('asks Windows for Acrylic for "My desktop", with the strength, and uses it when it says yes', async () => {
    const backdrop = show({ ui: { glassBackground: 'desktop' }, mica: true })
    await waitFor(() => expect(root().dataset.glass).toBe('desktop'))
    expect(backdrop).toHaveBeenCalledWith(true, 'calm')
  })

  it('uses a solid tint where Windows refuses the backdrop', async () => {
    show({ ui: { glassBackground: 'desktop' }, mica: false })
    await waitFor(() => expect(root().dataset.glass).toBe('solid'))
  })

  it('Shadow Mode uses the game’s art even when "My desktop" is chosen, and never asks for Mica', async () => {
    const backdrop = show({ ui: { glassBackground: 'desktop' }, tv: true })
    await waitFor(() => expect(root().dataset.glass).toBe('art'))
    // Never asked for; taken away (whatever the desktop had asked of Windows, a reloaded page forgets).
    expect(backdrop).not.toHaveBeenCalledWith(true, expect.anything())
    expect(backdrop).toHaveBeenCalledWith(false, 'calm')
  })

  it('draws nothing in another theme', async () => {
    show({ theme: 'obsidian' })
    await waitFor(() => expect(document.querySelector('.sh-glass')).toBeNull())
    expect(root().dataset.glass).toBeUndefined()
  })
})
