import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { playIpc, type LibraryItem, type PlaytimeView } from '@/lib/ipc'
import { saveIpc } from '@/lib/save-ipc'
import { SessionsChart, SpecStrip } from './details-spec'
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

it('shows four big numbers and says what is not known instead of inventing it (OB2)', async () => {
  vi.spyOn(playIpc, 'time').mockResolvedValue(
    playtime([session(Date.now() - HOUR * 5, HOUR)]),
  )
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
  expect(await within(glance).findByText('1 session on this PC')).toBeVisible()
  expect(glance).toHaveTextContent('10 / 40')
  expect(glance).toHaveTextContent('25% unlocked')
  expect(glance).toHaveTextContent('Main story · IGDB')
  expect(glance).toHaveTextContent('No save folder yet')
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
