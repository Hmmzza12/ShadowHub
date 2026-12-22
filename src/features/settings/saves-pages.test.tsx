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
import { libraryIpc, playIpc, type LibraryItem } from '@/lib/ipc'
import {
  saveIpc,
  type SaveProfileView,
  type SaveSnapshot,
  type SaveView,
} from '@/lib/save-ipc'
import { defaultUiPreferences, uiIpc } from '@/lib/ui-ipc'

const HOUR = 3_600_000
const copy = (id: string, ago: number, over: Partial<SaveSnapshot> = {}) =>
  ({
    id,
    profileId: `p-${id.split('-')[0]}`,
    createdAt: Date.now() - ago,
    reason: 'post_session',
    parentId: null,
    totalBytes: 2048,
    changedFiles: 1,
    pinned: false,
    state: 'available',
    contentHash: id,
    ...over,
  }) satisfies SaveSnapshot
const profile = (gameId: string, history: SaveSnapshot[]): SaveProfileView => ({
  profile: {
    id: `p-${gameId}`,
    gameId,
    gameSourceId: null,
    name: 'Default',
    active: true,
    autoBackup: true,
    createdAt: 1,
  },
  roots: [],
  history,
  bytes: history.reduce((sum, s) => sum + s.totalBytes, 0),
})
const view = (profiles: SaveProfileView[]): SaveView => ({
  profiles,
  jobs: [],
  settings: { autoBackup: true, keepLatest: 10, dailyDays: 30, capBytes: null },
  totalBytes: profiles.reduce((sum, p) => sum + p.bytes, 0),
  busy: false,
  gameTitles: { a: 'Ashen Gate', b: 'Iron Orchard', c: 'Neon Harbor' },
})
const game = (id: string, title: string, over: Partial<LibraryItem> = {}) =>
  ({
    id,
    title,
    sources: [],
    installations: [],
    saveStatus: 'local',
    ...over,
  }) satisfies LibraryItem

function configure(data: SaveView, items: LibraryItem[]) {
  vi.spyOn(appearanceIpc, 'state').mockResolvedValue(fallbackAppearance)
  vi.spyOn(uiIpc, 'get').mockResolvedValue(defaultUiPreferences)
  vi.spyOn(playIpc, 'statuses').mockResolvedValue([])
  vi.spyOn(saveIpc, 'view').mockImplementation(async (gameId) =>
    gameId
      ? {
          ...data,
          profiles: data.profiles.filter((p) => p.profile.gameId === gameId),
        }
      : data,
  )
  return vi
    .spyOn(libraryIpc, 'page')
    .mockResolvedValue({ revision: 1, total: items.length, items })
}

async function renderAt(path: string) {
  render(<App history={createMemoryHistory({ initialEntries: [path] })} />)
  return screen.findByRole('navigation', { name: 'Settings' })
}

afterEach(() => vi.restoreAllMocks())

describe('Saves & backups (Settings redesign)', () => {
  it('sums up the backups and offers the backup settings', async () => {
    const page = configure(
      view([
        profile('a', [copy('a-2', HOUR), copy('a-1', 30 * HOUR)]),
        profile('b', []),
      ]),
      [
        game('a', 'Ashen Gate'),
        game('b', 'Iron Orchard'),
        game('c', 'Neon Harbor', { saveStatus: 'conflict' }),
      ],
    )
    await renderAt('/settings?page=saves')
    const summary = await screen.findByRole('group', { name: 'Summary' })
    expect(summary.textContent).toContain('PROTECTED1 game')
    expect(summary.textContent).toContain('1 not backed up yet')
    expect(summary.textContent).toContain('2 copies')
    expect(page).toHaveBeenCalledWith(0, 50, 'saves', '', {
      sort: 'name',
      installedOnly: false,
    })
    // Save locations moved to each game's page: no list of games here any more.
    expect(screen.queryByRole('table')).toBeNull()
    expect(
      await screen.findByText('Neon Harbor has a save conflict.'),
    ).toBeTruthy()
    expect(
      screen.getByRole('radiogroup', { name: 'Copies kept per game' }),
    ).toBeTruthy()
    expect(
      screen.getByRole('radiogroup', { name: 'Also keep one copy per day' }),
    ).toBeTruthy()
    expect(screen.getByLabelText('Size limit per game in GB')).toHaveValue('')
    expect(screen.getByText("Now on each game's page")).toBeTruthy()
  })

  it('saves the size limit per game in bytes and keeps the other settings', async () => {
    configure(view([profile('a', [copy('a-1', HOUR)])]), [
      game('a', 'Ashen Gate'),
    ])
    const save = vi.spyOn(saveIpc, 'settings').mockResolvedValue(undefined)
    await renderAt('/settings?page=saves')
    const field = await screen.findByLabelText('Size limit per game in GB')
    fireEvent.change(field, { target: { value: '2' } })
    fireEvent.blur(field)
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith({
        autoBackup: true,
        keepLatest: 10,
        dailyDays: 30,
        capBytes: null,
        gameCapBytes: 2 * 1024 ** 3,
      }),
    )
  })

  it('shows a stored value that is none of the presets without rewriting it', async () => {
    const data = view([profile('a', [copy('a-1', HOUR)])])
    configure(
      { ...data, settings: { ...data.settings, keepLatest: 7, dailyDays: 14 } },
      [game('a', 'Ashen Gate')],
    )
    const save = vi.spyOn(saveIpc, 'settings').mockResolvedValue(undefined)
    await renderAt('/settings?page=saves')
    const keep = await screen.findByRole('radiogroup', {
      name: 'Copies kept per game',
    })
    expect(within(keep).getByRole('radio', { name: '7' })).toBeChecked()
    const daily = screen.getByRole('radiogroup', {
      name: 'Also keep one copy per day',
    })
    expect(within(daily).getByRole('radio', { name: '14 days' })).toBeChecked()
    expect(save).not.toHaveBeenCalled()
  })

  it('opens Restore this PC as its own page, still marking Saves & backups', async () => {
    configure(view([profile('a', [copy('a-1', HOUR)])]), [
      game('a', 'Ashen Gate'),
    ])
    vi.spyOn(saveIpc, 'restoreBatches').mockResolvedValue([])
    const nav = await renderAt('/settings?page=saves')
    fireEvent.click(
      await screen.findByRole('button', { name: 'Restore this PC…' }),
    )
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Restore this PC' }),
    ).toBeVisible()
    expect(screen.getByRole('list', { name: 'Steps' })).toBeTruthy()
    expect(
      within(nav).getByRole('button', { name: 'Saves & backups' }),
    ).toHaveAttribute('aria-current', 'page')
    expect(
      within(nav).queryByRole('button', { name: 'Restore this PC' }),
    ).toBeNull()
  })

  it('says when no game has a save location yet', async () => {
    configure(view([]), [])
    await renderAt('/settings?page=saves')
    const summary = await screen.findByRole('group', { name: 'Summary' })
    expect(summary.textContent).toContain('No save locations yet')
    expect(summary.textContent).toContain('Nothing yet')
    expect(summary.textContent).not.toContain('Every game with a save location')
    expect(
      screen.getByRole('button', { name: 'Back up all now' }),
    ).toBeDisabled()
  })
})

describe('Save history (Batch F2)', () => {
  it('lists the copies newest first and restores one after confirming', async () => {
    configure(
      view([
        profile('a', [
          copy('a-3', HOUR),
          copy('a-2', 2 * HOUR, { pinned: true, reason: 'manual' }),
          copy('a-1', 3 * HOUR),
        ]),
      ]),
      [game('a', 'Ashen Gate')],
    )
    const restore = vi.spyOn(saveIpc, 'restore').mockResolvedValue('job')
    const pin = vi.spyOn(saveIpc, 'pin').mockResolvedValue(undefined as never)
    // History opens from the game's Saves card (Settings redesign), at this address.
    await renderAt('/settings?page=saves&game=a')
    expect(
      await screen.findByRole('heading', {
        level: 1,
        name: 'Ashen Gate · save history',
      }),
    ).toBeVisible()
    const copies = await screen.findByRole('list', {
      name: 'Ashen Gate copies',
    })
    const items = within(copies).getAllByRole('listitem')
    expect(items).toHaveLength(3)
    expect(items[0]!.textContent).toContain('CURRENT')
    expect(items[1]!.textContent).toContain(
      'Kept · never removed automatically',
    )
    // Keeping a copy is local and free.
    fireEvent.click(within(items[2]!).getByRole('button', { name: 'Keep' }))
    await waitFor(() => expect(pin).toHaveBeenCalledWith('a-1', true))
    fireEvent.click(within(items[1]!).getByRole('button', { name: 'Restore…' }))
    const dialog = await screen.findByRole('dialog', {
      name: /^Restore Ashen Gate to /,
    })
    expect(restore).not.toHaveBeenCalled()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Restore' }))
    await waitFor(() => expect(restore).toHaveBeenCalledWith('a-2'))
    // Restore points are Cloud Plus: without it, the explainer offers the plans.
    expect(
      screen.getByText('Pin up to 10 moments per game, kept in Cloud forever'),
    ).toBeTruthy()
    // The save folder opens in File Explorer; a missing one says so.
    const open = vi
      .spyOn(saveIpc, 'openFolder')
      .mockRejectedValueOnce('save_folder_missing')
      .mockResolvedValue(undefined)
    fireEvent.click(screen.getByRole('button', { name: 'Open save folder' }))
    await waitFor(() => expect(open).toHaveBeenCalledWith('p-a'))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This folder can’t be found. Choose where the saves are now.',
    )
    fireEvent.click(screen.getByRole('button', { name: '‹ All games' }))
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Saves & backups' }),
    ).toBeVisible()
  })
})
