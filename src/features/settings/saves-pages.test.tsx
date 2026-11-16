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

describe('Saves & backups (Batch F1)', () => {
  it('sums up the backups and lists each game with a save location', async () => {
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
    expect(summary.textContent).toContain('PROTECTED1 of 2 games')
    expect(summary.textContent).toContain('1 not backed up yet')
    expect(summary.textContent).toContain('2 copies')
    expect(page).toHaveBeenCalledWith(0, 50, 'saves', '', {
      sort: 'name',
      installedOnly: false,
    })
    const table = screen.getByRole('table', { name: 'Games with save backups' })
    const rows = within(table).getAllByRole('row').slice(1)
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining('Ashen Gate'),
      expect.stringContaining('Iron Orchard'),
      expect.stringContaining('Neon Harbor'),
    ])
    // A game with copies opens its history; one without offers a first backup;
    // a conflict is resolved on the game's page (D34).
    expect(
      within(rows[0]!).getByRole('button', { name: 'History' }),
    ).toBeTruthy()
    expect(
      within(rows[1]!).getByRole('button', { name: 'Back up now' }),
    ).toBeTruthy()
    expect(within(rows[1]!).getByText('No backup yet')).toBeTruthy()
    expect(
      within(rows[2]!).getByRole('button', { name: 'Resolve…' }),
    ).toBeTruthy()
    expect(screen.getByText('Neon Harbor has a save conflict.')).toBeTruthy()
    expect(
      screen.getByRole('radiogroup', { name: 'Copies kept per game' }),
    ).toBeTruthy()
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

  it('says how to add a save location when no game has one', async () => {
    configure(view([]), [])
    await renderAt('/settings?page=saves')
    expect(await screen.findByText('No save locations yet.')).toBeTruthy()
    const summary = screen.getByRole('group', { name: 'Summary' })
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
    await renderAt('/settings?page=saves')
    fireEvent.click(await screen.findByRole('button', { name: 'History' }))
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
      'The save folder was not found',
    )
    fireEvent.click(screen.getByRole('button', { name: '‹ All games' }))
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Saves & backups' }),
    ).toBeVisible()
  })
})
