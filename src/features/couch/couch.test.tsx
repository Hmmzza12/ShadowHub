import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createMemoryHistory } from '@tanstack/react-router'
import { beforeEach, expect, it, vi } from 'vitest'
import { App } from '@/app/app'
import { libraryIpc, playIpc } from '@/lib/ipc'
import { metadataIpc } from '@/lib/metadata-ipc'
import { achievementIpc } from '@/lib/achievement-ipc'
import { couchIpc, defaultCouchSettings } from '@/lib/couch-ipc'
import { emitAction } from '@/features/controller/input'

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
  fireEvent.click(
    await screen.findByRole('button', { name: 'Couch mode · F11' }),
  )
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Fullscreen unavailable',
  )
  expect(screen.getByRole('button', { name: 'Couch mode · F11' })).toBeVisible()
  fireEvent.keyDown(window, { key: 'F11' })
  expect(
    await screen.findByRole('heading', { name: 'Your collection' }),
  ).toBeVisible()
  fireEvent.keyDown(window, { key: 'Escape' })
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
