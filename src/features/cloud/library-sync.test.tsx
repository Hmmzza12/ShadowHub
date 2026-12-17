import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { LibrarySync } from './library-sync'
import {
  cloudIpc as ipc,
  type LibrarySummary,
  type LibrarySyncStatus,
} from '@/lib/cloud-ipc'

const off: LibrarySyncStatus = {
  enabled: false,
  firstSyncDone: false,
  pendingReview: false,
  lastSync: null,
  undoUntil: null,
  errorCode: null,
}
const summary: LibrarySummary = {
  gamesChanged: 3,
  favorites: 2,
  hidden: 1,
  shown: 0,
  statuses: 0,
  editedFields: 1,
  settings: 0,
  sessions: 4,
  artwork: 1,
  matches: 0,
  notOnThisPc: 5,
  localGames: 40,
}
afterEach(() => vi.restoreAllMocks())
function show(status: LibrarySyncStatus, paid = true) {
  vi.spyOn(ipc, 'libraryStatus').mockResolvedValue(status)
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  render(
    <QueryClientProvider client={client}>
      <LibrarySync paid={paid} grace={false} />
    </QueryClientProvider>,
  )
}

it('is offered only with a Cloud plan', () => {
  show(off, false)
  expect(screen.getByText(/Available with Cloud and Cloud Plus\./)).toBeTruthy()
  expect(
    screen.getByRole('switch', { name: "Sync this PC's library and settings" }),
  ).toBeDisabled()
})

it('turning sync on starts a first sync that shows a preview and a settings choice', async () => {
  show(off)
  const enable = vi.spyOn(ipc, 'libraryEnable').mockResolvedValue()
  const sync = vi.spyOn(ipc, 'librarySync').mockResolvedValue({
    state: 'review',
    summary,
    firstSync: true,
    settingsDiffer: true,
  })
  const box = await screen.findByRole('switch', {
    name: "Sync this PC's library and settings",
  })
  await waitFor(() => expect(box).not.toBeDisabled())
  fireEvent.click(box)
  await waitFor(() => expect(enable).toHaveBeenCalledWith(true))
  expect(await screen.findByText('First sync on this PC')).toBeTruthy()
  expect(sync).toHaveBeenCalledWith(null)
  const changes = screen.getByRole('list', { name: 'Changes on this PC' })
  expect(changes.textContent).toContain('2 favorites')
  expect(changes.textContent).toContain('1 hidden game')
  expect(changes.textContent).toContain('1 edited title or detail')
  expect(changes.textContent).toContain('4 play sessions')
  expect(changes.textContent).toContain('1 artwork choice')
  expect(changes.textContent).not.toContain('metadata match')
  expect(changes.textContent).toContain(
    '5 games from other PCs that are not on this PC',
  )
  // Keeping this PC's settings is the default; the user picks the Cloud's.
  expect(
    screen.getByRole('radio', { name: "Keep this PC's settings" }),
  ).toBeChecked()
  fireEvent.click(
    screen.getByRole('radio', { name: 'Use the settings from your other PCs' }),
  )
  sync.mockResolvedValue({
    state: 'synced',
    summary,
    uploaded: true,
    downloadOnly: false,
  })
  fireEvent.click(screen.getByRole('button', { name: 'Apply all' }))
  await waitFor(() =>
    expect(sync).toHaveBeenLastCalledWith({
      accept: true,
      settings: 'use_cloud',
    }),
  )
  expect(
    await screen.findByText(/Updated from your other PCs: 2 favorites/),
  ).toBeTruthy()
  expect(screen.queryByText('First sync on this PC')).toBeNull()
})

it('games shown again are named apart from games hidden (F32)', async () => {
  show({
    ...off,
    enabled: true,
    firstSyncDone: true,
    pendingReview: true,
    lastSync: 1,
  })
  vi.spyOn(ipc, 'librarySync').mockResolvedValue({
    state: 'review',
    summary: { ...summary, gamesChanged: 21, hidden: 1, shown: 20 },
    firstSync: false,
    settingsDiffer: false,
  })
  fireEvent.click(await screen.findByRole('button', { name: 'Review changes' }))
  expect(await screen.findByText('20 games shown again')).toBeTruthy()
  expect(screen.getByText('1 hidden game')).toBeTruthy()
})
it('a large change waits for review, "Not now" changes nothing, and undo is offered', async () => {
  show({
    ...off,
    enabled: true,
    firstSyncDone: true,
    pendingReview: true,
    lastSync: 1,
    undoUntil: Date.now() + 86_400_000,
  })
  const sync = vi.spyOn(ipc, 'librarySync').mockResolvedValue({
    state: 'review',
    summary: { ...summary, gamesChanged: 60 },
    firstSync: false,
    settingsDiffer: false,
  })
  fireEvent.click(await screen.findByRole('button', { name: 'Review changes' }))
  expect(
    await screen.findByText('Review changes from your other PCs'),
  ).toBeTruthy()
  expect(screen.queryByRole('radiogroup')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Not now' }))
  expect(screen.queryByText('Review changes from your other PCs')).toBeNull()
  expect(sync).toHaveBeenCalledTimes(1)
  const undo = vi.spyOn(ipc, 'libraryUndo').mockResolvedValue(summary)
  fireEvent.click(
    screen.getByRole('button', {
      name: /Undo the last sync from your other PCs/,
    }),
  )
  await waitFor(() => expect(undo).toHaveBeenCalled())
  expect(
    await screen.findByText(
      "Undone on this PC. Your other PCs keep their library. Turn sync back on when you're ready.",
    ),
  ).toBeTruthy()
})

it('shows the stored error with its own message', async () => {
  show({ ...off, enabled: true, errorCode: 'cloud_library_newer_version' })
  expect(
    await screen.findByText(/Update SHADOW HUB on this PC to keep syncing/),
  ).toBeTruthy()
})

it('lists games known from other PCs read-only after the first sync', async () => {
  vi.spyOn(ipc, 'libraryRemoteGames').mockResolvedValue([
    {
      key: 'store:gog:9',
      name: 'Outer Wilds',
      favorite: true,
      status: 'playing',
    },
    { key: 'personal:p', name: null, favorite: false, status: null },
  ])
  show({ ...off, enabled: true, firstSyncDone: true, lastSync: 1 })
  expect(await screen.findByText('Games from your other PCs (2)')).toBeTruthy()
  const list = screen.getByRole('list', { name: 'Games from your other PCs' })
  expect(list.textContent).toContain('Outer Wilds · Favorite · Playing')
  expect(list.textContent).toContain('Unnamed game')
  expect(list.querySelector('button, input')).toBeNull()
})

it('refreshes the list from other PCs after a background sync', async () => {
  const remote = vi
    .spyOn(ipc, 'libraryRemoteGames')
    .mockResolvedValueOnce([
      {
        key: 'store:gog:9',
        name: 'Outer Wilds',
        favorite: false,
        status: null,
      },
    ])
    .mockResolvedValue([])
  const status = vi.spyOn(ipc, 'libraryStatus').mockResolvedValue({
    ...off,
    enabled: true,
    firstSyncDone: true,
    lastSync: 1,
  })
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  render(
    <QueryClientProvider client={client}>
      <LibrarySync paid grace={false} />
    </QueryClientProvider>,
  )
  expect(await screen.findByText('Games from your other PCs (1)')).toBeTruthy()
  // The scheduler syncs in the background; only the status is polled.
  status.mockResolvedValue({
    ...off,
    enabled: true,
    firstSyncDone: true,
    lastSync: 2,
  })
  await client.refetchQueries({ queryKey: ['cloud', 'library'], exact: true })
  await waitFor(() => expect(remote).toHaveBeenCalledTimes(2))
  await waitFor(() =>
    expect(screen.queryByText('Games from your other PCs (1)')).toBeNull(),
  )
})
