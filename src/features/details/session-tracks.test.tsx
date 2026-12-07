import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { playIpc } from '@/lib/ipc'
import { SessionTracks } from './session-tracks'

const HOUR = 3_600_000

function session(id: string, daysAgo: number, hours: number, ended = true) {
  const startedAt = Date.now() - daysAgo * 24 * HOUR
  return {
    id,
    startedAt,
    endedAt: ended ? startedAt + hours * HOUR : null,
    gameSourceId: null,
    state: 'ended',
    endReason: null,
  }
}

function open(sessions: ReturnType<typeof session>[]) {
  vi.spyOn(playIpc, 'time').mockResolvedValue({
    localMs: 0,
    correctionsMs: 0,
    sessions,
    reported: [],
    corrections: [],
  })
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SessionTracks gameId="g" />
    </QueryClientProvider>,
  )
}

afterEach(() => vi.restoreAllMocks())

describe('session tracks (Studio, ST4)', () => {
  it('lists the recorded sessions newest first with their length', async () => {
    open([
      session('a', 5, 2),
      session('b', 1, 1.5),
      session('c', 9, 0.5),
      // Not finished: it is not a track yet.
      session('d', 0, 1, false),
    ])
    const list = await screen.findByRole('list')
    const tracks = within(list).getAllByRole('listitem')
    expect(tracks).toHaveLength(3)
    expect(
      tracks.map((t) => t.querySelector('.sh-track__time')?.textContent),
    ).toEqual(['1 h 30 m', '2 h', '30 m'])
    // The newest is the highest number.
    expect(tracks[0]!.querySelector('.sh-track__no')).toHaveTextContent('03')
    expect(screen.getByText('3 sessions')).toBeVisible()
  })

  it('shows nothing when nothing has been recorded, and ten with a count of the rest otherwise', async () => {
    open([])
    await waitFor(() => expect(playIpc.time).toHaveBeenCalled())
    expect(screen.queryByText('No sessions recorded yet')).toBeNull()
    expect(screen.queryByRole('list')).toBeNull()
    expect(document.querySelector('.sh-tracks')).toBeNull()
    vi.restoreAllMocks()
    document.body.innerHTML = ''
    open(Array.from({ length: 13 }, (_, n) => session(`s${n}`, n + 1, 1)))
    expect(await screen.findAllByRole('listitem')).toHaveLength(10)
    expect(screen.getByText('and 3 earlier sessions')).toBeVisible()
  })
})
