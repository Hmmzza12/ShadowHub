import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { playIpc, type LaunchStatus } from '@/lib/ipc'
import { defaultUiPreferences, uiIpc, type UiPreferences } from '@/lib/ui-ipc'
import { windowIpc } from '@/lib/window-ipc'
import { GamesPage } from './games-page'
import { useMinimizeOnLaunch } from './minimize-on-launch'

function wrapper({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      {children}
    </QueryClientProvider>
  )
}

function preferences(changes: Partial<UiPreferences> = {}) {
  vi.spyOn(uiIpc, 'get').mockResolvedValue({
    ...defaultUiPreferences,
    ...changes,
  })
  return vi.spyOn(uiIpc, 'save').mockImplementation(async (next) => next)
}

function launch(id: string, state = 'running'): LaunchStatus {
  return {
    id,
    gameId: `game-${id}`,
    associationId: 'a',
    state,
    message: '',
    candidates: [],
    sessionId: null,
  }
}

afterEach(() => vi.restoreAllMocks())

describe('Games & launching (Batch E4)', () => {
  it('chooses what the window does when a game starts, on the desktop and in TV mode', async () => {
    const save = preferences()
    render(<GamesPage />, { wrapper })
    const desktop = await screen.findByRole('radiogroup', {
      name: 'SHADOW HUB window when a game starts',
    })
    expect(
      within(desktop).getByRole('radio', { name: 'Stay open' }),
    ).toHaveAttribute('aria-checked', 'true')
    const tv = screen.getByRole('radiogroup', {
      name: 'In TV mode when a game starts',
    })
    await waitFor(() =>
      expect(
        within(tv).getByRole('radio', { name: 'Minimize' }),
      ).toHaveAttribute('aria-checked', 'true'),
    )
    fireEvent.click(within(desktop).getByRole('radio', { name: 'Minimize' }))
    await waitFor(() =>
      expect(save).toHaveBeenLastCalledWith(
        expect.objectContaining({ launchWindowDesktop: 'minimize' }),
        expect.anything(),
      ),
    )
    // What the app cannot do yet says so; the shortcut is shown as a key.
    expect(screen.getAllByText('Later update')).toHaveLength(4)
    expect(screen.getByText('F11')).toBeVisible()
  })
})

describe('minimize when a game starts (D39)', () => {
  it('minimizes once when a new launch is running and the mode says Minimize', async () => {
    preferences({ launchWindowDesktop: 'minimize' })
    const minimize = vi.spyOn(windowIpc, 'minimize').mockResolvedValue()
    const statuses = vi
      .spyOn(playIpc, 'statuses')
      .mockResolvedValueOnce([launch('old')])
      .mockResolvedValue([launch('old'), launch('new')])
    const view = renderHook(() => useMinimizeOnLaunch(false), { wrapper })
    await waitFor(() => expect(statuses).toHaveBeenCalledTimes(2), {
      timeout: 5000,
    })
    await waitFor(() => expect(minimize).toHaveBeenCalledTimes(1))
    view.unmount()
  })

  it('stays open when the mode says Stay open, and never reacts to a game already running', async () => {
    preferences({ launchWindowDesktop: 'stay', launchWindowTv: 'minimize' })
    const minimize = vi.spyOn(windowIpc, 'minimize').mockResolvedValue()
    const statuses = vi
      .spyOn(playIpc, 'statuses')
      .mockResolvedValueOnce([])
      .mockResolvedValue([launch('new')])
    renderHook(() => useMinimizeOnLaunch(false), { wrapper })
    await waitFor(() => expect(statuses).toHaveBeenCalledTimes(2), {
      timeout: 5000,
    })
    expect(minimize).not.toHaveBeenCalled()

    vi.mocked(playIpc.statuses).mockResolvedValue([launch('running-at-start')])
    renderHook(() => useMinimizeOnLaunch(true), { wrapper })
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(minimize).not.toHaveBeenCalled()
  })
})
