import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createMemoryHistory } from '@tanstack/react-router'
import { beforeEach, expect, it, vi } from 'vitest'
import { App } from '@/app/app'
import { libraryIpc, playIpc } from '@/lib/ipc'
import { metadataIpc } from '@/lib/metadata-ipc'
import { achievementIpc } from '@/lib/achievement-ipc'
import { couchIpc, defaultCouchSettings } from '@/lib/couch-ipc'
import { emitAction } from '@/features/controller/input'
import { onlineManager } from '@tanstack/react-query'

beforeEach(() => {
  vi.restoreAllMocks()
  vi.spyOn(couchIpc, 'state').mockResolvedValue({
    preferences: defaultCouchSettings,
    fullscreen: false,
  })
  vi.spyOn(couchIpc, 'fullscreen').mockImplementation(async (value) => value)
  vi.spyOn(libraryIpc, 'revision').mockResolvedValue(1)
  vi.spyOn(libraryIpc, 'sourceStatuses').mockResolvedValue([])
  vi.spyOn(libraryIpc, 'page').mockImplementation(async (offset, limit) => ({
    revision: 1,
    total: 5000,
    items: Array.from({ length: limit }, (_, i) => ({
      id: `game-${offset + i}`,
      title: `Game ${offset + i}`,
      sources: [],
      installations: [],
    })),
  }))
})
function open(path = '/couch') {
  return render(
    <App history={createMemoryHistory({ initialEntries: [path] })} />,
  )
}
it('renders bounded tiles and navigates beyond mounted rows', async () => {
  open()
  const first = await screen.findByRole('button', {
    name: 'Game 0',
  })
  first.focus()
  expect(document.querySelectorAll('[data-tile-index]').length).toBeLessThan(40)
  for (let i = 0; i < 30; i++) {
    act(() => emitAction('down'))
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  await waitFor(() =>
    expect(
      Number((document.activeElement as HTMLElement).dataset.tileIndex),
    ).toBeGreaterThan(99),
  )
  expect(libraryIpc.page).toHaveBeenCalledWith(100, 100, 'all', '')
})
it('virtual keyboard submits search and cancels without changing it', async () => {
  open()
  fireEvent.click(await screen.findByRole('button', { name: 'Search' }))
  fireEvent.click(screen.getByRole('button', { name: 'A' }))
  fireEvent.click(screen.getByRole('button', { name: 'Space' }))
  fireEvent.click(screen.getByRole('button', { name: '1' }))
  fireEvent.click(screen.getAllByRole('button', { name: 'Search' }).at(-1)!)
  await waitFor(() =>
    expect(libraryIpc.page).toHaveBeenCalledWith(0, 100, 'all', 'A 1'),
  )
  fireEvent.click(screen.getByRole('button', { name: 'Search' }))
  act(() => emitAction('back'))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Search' })).toHaveFocus()
})
it('fullscreen failure preserves a usable desktop and F11 can retry', async () => {
  vi.mocked(couchIpc.fullscreen).mockRejectedValueOnce('Fullscreen unavailable')
  open('/library')
  fireEvent.click(await screen.findByRole('button', { name: 'TV mode (F11)' }))
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Fullscreen unavailable',
  )
  expect(screen.getByRole('button', { name: 'TV mode (F11)' })).toBeVisible()
  fireEvent.keyDown(window, { key: 'F11' })
  expect(
    await screen.findByRole('heading', { name: 'Your collection' }),
  ).toBeVisible()
  // Esc is Back and stays in TV mode; F11 leaves.
  fireEvent.keyDown(window, { key: 'F11' })
  await waitFor(() =>
    expect(couchIpc.fullscreen).toHaveBeenLastCalledWith(false),
  )
})
it('uses existing launch command once and does not label URI dispatch Running', async () => {
  vi.spyOn(metadataIpc, 'details').mockResolvedValue({
    gameId: 'g',
    title: 'Fixture',
    revision: 1,
    collection: null,
    fields: [],
    artwork: [],
    matches: [],
    refresh: [],
    audit: [],
  })
  vi.spyOn(playIpc, 'choices').mockResolvedValue([
    {
      associationId: 'source',
      label: 'Fixture source',
      preferred: true,
      available: true,
      message: 'Ready',
    },
  ])
  vi.spyOn(playIpc, 'statuses').mockResolvedValue([])
  vi.spyOn(playIpc, 'time').mockResolvedValue({
    localMs: 0,
    correctionsMs: 0,
    sessions: [],
    reported: [],
    corrections: [],
  })
  vi.spyOn(achievementIpc, 'details').mockRejectedValue('Unavailable')
  vi.spyOn(playIpc, 'launch').mockResolvedValue({
    id: 'launch',
    gameId: 'g',
    associationId: 'source',
    state: 'waiting',
    message: 'Waiting for process',
    candidates: [],
    sessionId: null,
  })
  open('/couch/game/g')
  const button = await screen.findByRole('button', {
    name: 'Play',
  })
  await waitFor(() => expect(button).toBeEnabled())
  button.focus()
  act(() => {
    emitAction('confirm')
    emitAction('confirm')
  })
  await waitFor(() => expect(playIpc.launch).toHaveBeenCalledTimes(1))
  expect(playIpc.launch).toHaveBeenCalledWith('g', 'source')
  expect(await screen.findByText(/waiting · Waiting for process/)).toBeVisible()
  expect(
    screen.queryByText('Running · game process confirmed'),
  ).not.toBeInTheDocument()
})

it('filters through the existing library service and keeps a usable empty state', async () => {
  vi.mocked(libraryIpc.page).mockResolvedValue({
    revision: 1,
    total: 0,
    items: [],
  })
  open()
  fireEvent.click(await screen.findByRole('button', { name: 'Favorites' }))
  await waitFor(() =>
    expect(libraryIpc.page).toHaveBeenCalledWith(0, 100, 'favorites', ''),
  )
  expect(screen.getByText(/No games in this view/)).toBeVisible()
  act(() => emitAction('next'))
  await waitFor(() =>
    expect(libraryIpc.page).toHaveBeenCalledWith(0, 100, 'installed', ''),
  )
})

it('loads local IPC data even when WebView reports offline', async () => {
  onlineManager.setOnline(false)
  try {
    open()
    expect(await screen.findByRole('button', { name: 'Game 0' })).toBeVisible()
    expect(libraryIpc.page).toHaveBeenCalled()
  } finally {
    onlineManager.setOnline(true)
  }
})

it('persists startup preference without a connected controller and reports save failure', async () => {
  vi.spyOn(couchIpc, 'save').mockImplementation(async (settings) => settings)
  open('/couch/settings')
  const startup = await screen.findByRole('button', {
    name: 'Start in fullscreen: Off',
  })
  fireEvent.click(startup)
  expect(
    await screen.findByRole('button', { name: 'Start in fullscreen: On' }),
  ).toHaveAttribute('aria-pressed', 'true')
  expect(couchIpc.save).toHaveBeenCalledWith({
    ...defaultCouchSettings,
    startupFullscreen: true,
  })
  vi.mocked(couchIpc.save).mockRejectedValueOnce('Storage is unavailable')
  fireEvent.click(screen.getByRole('button', { name: 'Increase deadzone' }))
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Storage is unavailable',
  )
  expect(
    screen.getByRole('button', { name: 'Return to desktop' }),
  ).toBeEnabled()
})

it('restores a fullscreen startup to the couch route; Back never leaves TV mode, F11 does', async () => {
  vi.mocked(couchIpc.state).mockResolvedValue({
    preferences: { ...defaultCouchSettings, startupFullscreen: true },
    fullscreen: true,
  })
  open('/library')
  expect(
    await screen.findByRole('heading', { name: 'Your collection' }),
  ).toBeVisible()
  // On the TV home, B (and Esc) do nothing.
  act(() => emitAction('back'))
  fireEvent.keyDown(window, { key: 'Escape' })
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(couchIpc.fullscreen).not.toHaveBeenCalledWith(false)
  expect(screen.getByRole('heading', { name: 'Your collection' })).toBeVisible()
  fireEvent.keyDown(window, { key: 'F11' })
  await waitFor(() => expect(couchIpc.fullscreen).toHaveBeenCalledWith(false))
})

it('requires explicit selection when the preferred source is unavailable and follows watcher completion', async () => {
  vi.spyOn(metadataIpc, 'details').mockResolvedValue({
    gameId: 'g',
    title: 'Fixture',
    revision: 1,
    collection: null,
    fields: [],
    artwork: [],
    matches: [],
    refresh: [],
    audit: [],
  })
  vi.spyOn(playIpc, 'choices').mockResolvedValue([
    {
      associationId: 'missing',
      label: 'Missing installation',
      preferred: true,
      available: false,
      message: 'Not installed',
    },
    {
      associationId: 'ready',
      label: 'Local fixture',
      preferred: false,
      available: true,
      message: 'Ready',
    },
  ])
  const statuses = vi.spyOn(playIpc, 'statuses').mockResolvedValue([])
  vi.spyOn(playIpc, 'time').mockResolvedValue({
    localMs: 60000,
    correctionsMs: 10000,
    sessions: [],
    reported: [],
    corrections: [],
  })
  vi.spyOn(achievementIpc, 'details').mockRejectedValue('Unavailable')
  const status = {
    id: 'new',
    gameId: 'g',
    associationId: 'ready',
    state: 'running',
    message: 'Verified',
    candidates: [],
    sessionId: 'session',
  }
  vi.spyOn(playIpc, 'launch').mockResolvedValue(status)
  open('/couch/game/g')
  const play = await screen.findByRole('button', { name: 'Play' })
  expect(play).toBeDisabled()
  fireEvent.click(await screen.findByRole('button', { name: /Local fixture/ }))
  await waitFor(() => expect(play).toBeEnabled())
  fireEvent.click(play)
  expect(
    await screen.findByText('Running · game process confirmed'),
  ).toBeVisible()
  expect(screen.getByText('Local: 1 minutes')).toBeVisible()
  statuses.mockResolvedValue([
    { ...status, state: 'completed', message: 'Two absent polls' },
  ])
  expect(
    await screen.findByText(
      'completed · Two absent polls',
      {},
      { timeout: 3000 },
    ),
  ).toBeVisible()
  expect(playIpc.launch).toHaveBeenCalledWith('g', 'ready')
  expect(play).toBeEnabled()
  const favorite = screen.getByRole('button', { name: 'Favorite' })
  favorite.focus()
  fireEvent(window, new Event('blur'))
  document.body.focus()
  fireEvent(window, new Event('focus'))
  expect(favorite).toHaveFocus()
})

it('asks for a button press until a controller is seen, with keyboard hints meanwhile', async () => {
  vi.stubGlobal('navigator', {
    ...navigator,
    getGamepads: () => [],
  })
  open()
  expect(
    await screen.findByText('Press any button on your controller'),
  ).toBeVisible()
  expect(
    screen.getByText('Enter · Select | Esc · Back | Arrows · Navigate'),
  ).toBeVisible()
  expect(screen.queryByText(/Button 0/)).toBeNull()
  vi.unstubAllGlobals()
})
