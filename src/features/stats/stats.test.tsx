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
import { libraryIpc, playIpc } from '@/lib/ipc'
import { metadataIpc } from '@/lib/metadata-ipc'
import { statsIpc, type DiskView, type StatsView } from '@/lib/stats-ipc'
import { storeIpc } from '@/lib/store-ipc'
import { defaultUiPreferences, uiIpc } from '@/lib/ui-ipc'
import { makeCards } from './year-cards'

const HOUR = 3_600_000

const year: StatsView = {
  period: 'year',
  year: 2026,
  playedMs: 412 * HOUR,
  storeExtraMs: 0,
  previousMs: 349 * HOUR,
  gamesPlayed: 38,
  firstTime: 9,
  completed: 9,
  completedPrevious: 6,
  longest: {
    gameId: 'a',
    title: 'Ashen Gate',
    ms: 6 * HOUR + 12 * 60_000,
    startedAt: new Date(2026, 2, 14, 12).getTime(),
  },
  buckets: [
    { key: 1, ms: 20 * HOUR },
    { key: 9, ms: 70 * HOUR },
    { key: 12, ms: 40 * HOUR },
  ],
  mostPlayed: [
    { gameId: 'a', title: 'Ashen Gate', coverId: null, ms: 86 * HOUR },
    { gameId: 'b', title: 'Neon Harbor', coverId: null, ms: 54 * HOUR },
  ],
  byStore: [
    { storeId: 'steam', label: 'Steam', ms: 300 * HOUR },
    { storeId: 'epic', label: 'Epic Games Store', ms: 112 * HOUR },
  ],
  stores: 2,
  years: [2026, 2025],
}

function configure() {
  vi.spyOn(appearanceIpc, 'state').mockResolvedValue(fallbackAppearance)
  vi.spyOn(uiIpc, 'get').mockResolvedValue(defaultUiPreferences)
  vi.spyOn(libraryIpc, 'page').mockResolvedValue({
    revision: 1,
    total: 0,
    items: [],
  })
  vi.spyOn(libraryIpc, 'revision').mockResolvedValue(1)
  vi.spyOn(libraryIpc, 'sourceStatuses').mockResolvedValue([])
  vi.spyOn(libraryIpc, 'counts').mockResolvedValue({
    all: 0,
    recent: 0,
    favorites: 0,
    installed: 0,
    wanted: 0,
    backlog: 0,
    playing: 0,
    completed: 0,
    sources: [],
  })
  vi.spyOn(playIpc, 'statuses').mockResolvedValue([])
  vi.spyOn(storeIpc, 'count').mockResolvedValue(0)
  vi.spyOn(metadataIpc, 'image').mockRejectedValue('none')
}

const show = (path: string) =>
  render(<App history={createMemoryHistory({ initialEntries: [path] })} />)

afterEach(() => vi.restoreAllMocks())

describe('Stats (C2)', () => {
  it('shows the year’s totals, the chart, the most played and the stores, from recorded sessions', async () => {
    configure()
    vi.spyOn(statsIpc, 'view').mockResolvedValue(year)
    show('/discover/stats')
    const totals = await screen.findByRole('group', { name: 'Totals' })
    expect(within(totals).getByText('412 h')).toBeVisible()
    expect(within(totals).getByText('+18% vs 2025')).toBeVisible()
    expect(within(totals).getByText('38')).toBeVisible()
    expect(within(totals).getByText('9 for the first time')).toBeVisible()
    expect(
      within(totals).getByText('6 h 12 min'.replace(' min', ' min')),
    ).toBeVisible()
    expect(within(totals).getByText(/Ashen Gate · Mar 14/)).toBeVisible()
    const chart = screen.getByRole('list', { name: 'Hours' })
    expect(
      within(chart)
        .getAllByRole('listitem')
        .map((bar) => bar.getAttribute('aria-label')),
    ).toEqual([
      'J: 20 h',
      'F: 0 min',
      'M: 0 min',
      'A: 0 min',
      'M: 0 min',
      'J: 0 min',
      'J: 0 min',
      'A: 0 min',
      'S: 70 h',
      'O: 0 min',
      'N: 0 min',
      'D: 40 h',
    ])
    expect(screen.getByText(/September was your biggest/)).toBeVisible()
    const top = screen.getByRole('region', { name: 'Most played' })
    expect(within(top).getByText('86 h')).toBeVisible()
    expect(within(top).getByText('Steam 73%')).toBeVisible()
    expect(within(top).getByText('Epic Games Store 27%')).toBeVisible()
    expect(screen.getByText('Your 2026 in games is ready')).toBeVisible()
  })

  it('all time adds the stores’ own play time and says so; the charts stay sessions (B1)', async () => {
    configure()
    vi.spyOn(statsIpc, 'view').mockResolvedValue({
      ...year,
      period: 'all',
      playedMs: 100 * HOUR,
      storeExtraMs: 250 * HOUR,
    })
    show('/discover/stats')
    const totals = await screen.findByRole('group', { name: 'Totals' })
    expect(within(totals).getByText('350 h')).toBeVisible()
    expect(within(totals).getByText('incl. Steam')).toBeVisible()
  })

  it('asks for another period and says plainly when nothing was played', async () => {
    configure()
    const view = vi.spyOn(statsIpc, 'view').mockResolvedValue({
      ...year,
      period: 'month',
      playedMs: 0,
      gamesPlayed: 0,
      buckets: [],
      mostPlayed: [],
      byStore: [],
      longest: null,
    })
    show('/discover/stats')
    fireEvent.click(await screen.findByRole('button', { name: 'This month' }))
    await waitFor(() => expect(view).toHaveBeenCalledWith('month', null))
    expect(
      await screen.findByText(/No play recorded this month yet/),
    ).toBeVisible()
    expect(screen.queryByText('Your 2026 in games is ready')).toBeNull()
  })

  it('says so when the stats cannot be read', async () => {
    configure()
    vi.spyOn(statsIpc, 'view').mockRejectedValue('no')
    show('/discover/stats')
    expect(await screen.findByText('Stats couldn’t be read.')).toBeVisible()
  })
})

describe('Year in review (C3)', () => {
  it('builds six cards from the year and leaves out any it has nothing for', () => {
    const cards = makeCards(year)
    expect(cards.map((card) => card.id)).toEqual([
      'total',
      'top',
      'finished',
      'longest',
      'new',
      'stores',
    ])
    expect(cards[0]!.big).toBe('412 h')
    expect(cards[2]!.lines[0]).toBe('3 more than 2025.')
    const bare = makeCards({
      ...year,
      completed: 0,
      longest: null,
      firstTime: 0,
      byStore: [],
      mostPlayed: [],
    })
    expect(bare.map((card) => card.id)).toEqual(['total'])
  })

  it('steps through the cards by click and by the arrow key, and offers Save and Copy, posting nothing', async () => {
    configure()
    vi.spyOn(statsIpc, 'view').mockResolvedValue(year)
    show('/discover/year')
    expect(
      await screen.findByText(
        'Your year in games'.replace('in games', 'in games'),
        { exact: false },
      ),
    ).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Next card' }))
    expect(await screen.findByText('Ashen Gate')).toBeVisible()
    fireEvent.keyDown(window, { key: 'ArrowRight' })
    expect(await screen.findByText('9 games')).toBeVisible()
    fireEvent.keyDown(window, { key: 'ArrowLeft' })
    expect(await screen.findByText('Ashen Gate')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Save as image' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Copy image' })).toBeEnabled()
    expect(screen.getByText(/nothing is posted for you/)).toBeVisible()
  })
})

describe('Disk space (C5)', () => {
  const disk: DiskView = {
    drives: [
      {
        drive: 'D:',
        label: 'Games',
        totalBytes: 1e12,
        freeBytes: 4e11,
        gamesBytes: 3e11,
      },
      { drive: 'E:', totalBytes: null, freeBytes: null, gamesBytes: 5e9 },
    ],
    games: [
      {
        gameId: 'big',
        title: 'Big Game',
        coverId: null,
        bytes: 2.5e11,
        drive: 'D:',
        lastPlayedAt: Date.now() - 3 * 86_400_000,
      },
      {
        gameId: 'small',
        title: 'Small Game',
        coverId: null,
        bytes: 5e9,
        drive: 'E:',
        lastPlayedAt: null,
      },
    ],
    unknown: 2,
    ownBytes: 48e6,
    logsBytes: 2e6,
  }

  it('lists the drives, the biggest games, SHADOW HUB’s own files and the games it could not measure', async () => {
    configure()
    vi.spyOn(statsIpc, 'disk').mockResolvedValue(disk)
    vi.spyOn(playIpc, 'handoffChoices').mockImplementation(async (id) =>
      id === 'big'
        ? [
            {
              associationId: 'assoc',
              label: 'Steam',
              preferred: true,
              available: true,
              message: '',
            },
          ]
        : [],
    )
    const handoff = vi.spyOn(playIpc, 'handoff').mockResolvedValue()
    vi.spyOn(playIpc, 'folder').mockResolvedValue(null)
    show('/settings?page=disk')
    const drives = await screen.findByRole('list', { name: 'Drives' })
    expect(within(drives).getByText('400 GB free of 1.0 TB')).toBeVisible()
    expect(within(drives).getByText('Size not available')).toBeVisible()
    expect(within(drives).getByText('D: · Games')).toBeVisible()
    const list = screen.getByRole('list', { name: 'Biggest games' })
    const rows = within(list).getAllByRole('listitem')
    expect(
      rows.map((row) => within(row).getByText(/Game$/).textContent),
    ).toEqual(['Big Game', 'Small Game'])
    expect(within(rows[0]!).getByText('250 GB')).toBeVisible()
    expect(within(rows[0]!).getByText(/Played 3 days ago/)).toBeVisible()
    expect(within(rows[1]!).getByText(/Never played/)).toBeVisible()
    expect(
      screen.getByText(/2 installed games’ sizes couldn’t be read/),
    ).toBeVisible()
    expect(screen.getByText(/^48 MB in all, with your library/)).toBeVisible()
    expect(
      screen.getByText(/^2 MB · only the newest 4 MB are kept/),
    ).toBeVisible()
    fireEvent.click(
      await within(rows[0]!).findByRole('button', {
        name: /Uninstall in Steam/,
      }),
    )
    await waitFor(() =>
      expect(handoff).toHaveBeenCalledWith('big', 'assoc', 'uninstall'),
    )
    expect(
      await within(rows[1]!).findByText('Uninstall from its own store'),
    ).toBeVisible()
  })

  it('shows the picture cache and clears it only after asking, naming what stays', async () => {
    configure()
    vi.spyOn(statsIpc, 'disk').mockResolvedValue(disk)
    vi.spyOn(playIpc, 'handoffChoices').mockResolvedValue([])
    const pictures = vi.spyOn(statsIpc, 'pictures').mockResolvedValue({
      pictures: 640,
      bytes: 812e6,
      keptPictures: 3,
      keptBytes: 4e6,
    })
    const clear = vi
      .spyOn(statsIpc, 'clearPictures')
      .mockResolvedValue({ pictures: 637, bytes: 808e6 })
    show('/settings?page=disk')
    expect(
      await screen.findByText(
        /812 MB · 640 downloaded pictures, safe to clear/,
      ),
    ).toBeVisible()
    expect(
      screen.getByText(
        /3 of them are your own \(4 MB\) and stay when you clear/,
      ),
    ).toBeVisible()
    fireEvent.click(
      screen.getByRole('button', { name: 'Clear artwork and icons' }),
    )
    // It asks first, and nothing is cleared yet.
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(/Your own images stay/)).toBeVisible()
    expect(clear).not.toHaveBeenCalled()
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Clear pictures' }),
    )
    await waitFor(() => expect(clear).toHaveBeenCalledTimes(1))
    expect(
      await screen.findByText(
        /Cleared 637 pictures \(808 MB\)\. Covers and artwork are coming back\./,
      ),
    ).toBeVisible()
    expect(pictures).toHaveBeenCalled()
  })
})
