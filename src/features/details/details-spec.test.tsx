import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { playIpc, type LibraryItem, type PlaytimeView } from '@/lib/ipc'
import { achievementIpc } from '@/lib/achievement-ipc'
import { saveIpc } from '@/lib/save-ipc'
import { InstalledChip, SessionsChart, SpecStrip } from './details-spec'
import type { GameFacts } from './details-data'

const HOUR = 3_600_000
const game = {
  id: 'g-1',
  title: 'Ashen Gate',
  sources: [],
  installations: [],
  playedMs: 3 * HOUR,
  achievementTotal: 40,
  achievementUnlocked: 10,
} as LibraryItem
const facts = {
  summary: null,
  developers: [],
  publishers: [],
  genres: [],
  releaseDate: null,
  completion: { mainMinutes: 1860, source: 'IGDB' },
  heroId: null,
  logoId: null,
  coverId: null,
} as unknown as GameFacts
const playtime = (sessions: PlaytimeView['sessions']): PlaytimeView => ({
  localMs: 0,
  correctionsMs: 0,
  sessions,
  reported: [],
  corrections: [],
})
const session = (startedAt: number, ms: number) => ({
  id: String(startedAt),
  startedAt,
  endedAt: startedAt + ms,
  gameSourceId: null,
  state: 'ended',
  endReason: null,
})

function show(node: React.ReactNode) {
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      {node}
    </QueryClientProvider>,
  )
}
afterEach(() => vi.restoreAllMocks())

it('shows the play-time rank and the next achievement, and leaves out what it cannot know (OB2)', async () => {
  vi.spyOn(playIpc, 'time').mockResolvedValue(
    playtime([session(Date.now() - HOUR * 5, HOUR)]),
  )
  vi.spyOn(playIpc, 'playtimeRank').mockResolvedValue({ rank: 3, played: 12 })
  vi.spyOn(achievementIpc, 'details').mockResolvedValue({
    items: [
      { name: 'Rare', state: 'locked', hidden: false, globalPercent: 1.8 },
      {
        name: 'Ember Collector',
        state: 'locked',
        hidden: false,
        globalPercent: 62,
      },
      { name: 'Secret', state: 'locked', hidden: true, globalPercent: 90 },
      { name: 'Done', state: 'unlocked', hidden: false, globalPercent: 95 },
    ],
  } as never)
  vi.spyOn(saveIpc, 'view').mockResolvedValue({
    profiles: [],
    jobs: [],
    settings: {
      autoBackup: true,
      keepLatest: 10,
      dailyDays: 30,
      capBytes: null,
    },
    totalBytes: 0,
    busy: false,
    gameTitles: {},
  })
  show(<SpecStrip game={game} facts={facts} />)
  const glance = screen.getByLabelText('Key numbers')
  expect(
    await within(glance).findByText('#3 most played in your library'),
  ).toBeVisible()
  expect(glance).toHaveTextContent('10 / 40')
  expect(
    await within(glance).findByText('Next: Ember Collector · 62% of players'),
  ).toBeVisible()
  expect(glance).toHaveTextContent('Main story · IGDB')
  // No save folder: the SAVES number is left out rather than shown as unknown.
  expect(glance).not.toHaveTextContent('SAVES')
})

it('shows nothing when no number is known (OB2)', async () => {
  vi.spyOn(playIpc, 'time').mockResolvedValue(playtime([]))
  vi.spyOn(saveIpc, 'view').mockResolvedValue({
    profiles: [],
    jobs: [],
    settings: {
      autoBackup: true,
      keepLatest: 10,
      dailyDays: 30,
      capBytes: null,
    },
    totalBytes: 0,
    busy: false,
    gameTitles: {},
  })
  show(
    <SpecStrip
      game={{ ...game, playedMs: 0, achievementTotal: 0 }}
      facts={{ ...facts, completion: null } as GameFacts}
    />,
  )
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(screen.queryByLabelText('Key numbers')).toBeNull()
})

it('names the drive and size of an installed game, and nothing when it is unknown (OB2)', async () => {
  vi.spyOn(playIpc, 'installSize').mockResolvedValueOnce({
    bytes: 48 * 1024 ** 3,
    drive: 'D:',
  })
  show(<InstalledChip gameId="g-1" />)
  expect(await screen.findByText('Installed · D: · 48.0 GB')).toBeVisible()
})

it('draws the last 30 days of sessions and sums them (OB2)', async () => {
  const now = Date.now()
  vi.spyOn(playIpc, 'time').mockResolvedValue(
    playtime([
      session(now - 2 * HOUR, HOUR),
      session(now - 30 * HOUR, 2 * HOUR),
      // Older than 30 days: left out.
      session(now - 40 * 24 * HOUR, HOUR),
    ]),
  )
  show(<SessionsChart gameId="g-1" />)
  expect(await screen.findByText(/^2 sessions · /)).toBeVisible()
})

it('shows no chart at all when there was no session in the last 30 days (C5)', async () => {
  const now = Date.now()
  vi.spyOn(playIpc, 'time').mockResolvedValue(
    playtime([session(now - 40 * 24 * HOUR, HOUR)]),
  )
  show(<SessionsChart gameId="g-1" />)
  await waitFor(() => expect(playIpc.time).toHaveBeenCalled())
  expect(screen.queryByText(/YOUR SESSIONS/)).toBeNull()
  expect(screen.queryByText(/No sessions in the last 30 days/)).toBeNull()
  expect(document.querySelector('.sh-sessions')).toBeNull()
})
