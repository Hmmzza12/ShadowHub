import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setMotionConditions } from '@/features/motion/motion'
import { achievementIpc } from '@/lib/achievement-ipc'
import { saveIpc } from '@/lib/save-ipc'
import { SessionSummary } from './session-summary'

const running = vi.hoisted(() => ({
  value: null as null | { gameId: string; title: string; startedAt: number },
}))

vi.mock('@/features/shell/shell-data', () => ({
  useRunningGame: () => running.value,
}))

const NOW = Date.UTC(2026, 11, 8, 12, 0, 0)

function mount() {
  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <SessionSummary />
    </QueryClientProvider>,
  )
  const again = () =>
    view.rerender(
      <QueryClientProvider client={new QueryClient()}>
        <SessionSummary />
      </QueryClientProvider>,
    )
  return again
}

/** The session of a game, in the backend's own units: milliseconds since the epoch. */
function session(minutes: number) {
  running.value = {
    gameId: 'g',
    title: 'Ashen Gate',
    startedAt: NOW - minutes * 60_000,
  }
}

describe('the session summary (D66 26)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    vi.setSystemTime(NOW)
    setMotionConditions({ reduceMotion: true })
    vi.spyOn(saveIpc, 'view').mockResolvedValue({
      profiles: [
        {
          profile: { gameId: 'g' },
          history: [{ state: 'available', createdAt: NOW - 30_000 }],
        },
      ],
    } as never)
    vi.spyOn(achievementIpc, 'details').mockResolvedValue({
      items: [
        {
          id: 'a',
          name: 'Ember Lord',
          state: 'unlocked',
          unlockedAt: NOW - 20 * 60_000,
          globalPercent: 2.1,
        },
        {
          id: 'b',
          name: 'Before the session',
          state: 'unlocked',
          unlockedAt: NOW - 500 * 60_000,
          globalPercent: 40,
        },
        { id: 'c', name: 'Still locked', state: 'locked', unlockedAt: null },
      ],
    } as never)
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    running.value = null
  })

  it('says what the session that just ended was: time, backup, and what unlocked during it', async () => {
    session(72)
    const again = mount()
    // Nothing while the game runs.
    expect(screen.queryByRole('status', { name: /your session/ })).toBeNull()
    running.value = null
    again()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500)
    })
    const card = screen.getByRole('status', {
      name: 'Ashen Gate: your session',
    })
    expect(card).toHaveTextContent('+1 h 12 m')
    expect(card).toHaveTextContent('Backed up')
    // Only the achievement unlocked after the game started, with its share of players.
    expect(card).toHaveTextContent('Ember Lord')
    expect(card).toHaveTextContent('2.1% of players')
    expect(card).not.toHaveTextContent('Before the session')
    expect(card).not.toHaveTextContent('Still locked')
  })

  it('shows nothing for a session under a minute', async () => {
    running.value = {
      gameId: 'g',
      title: 'Ashen Gate',
      startedAt: NOW - 30_000,
    }
    const again = mount()
    running.value = null
    again()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000)
    })
    expect(screen.queryByRole('status', { name: /your session/ })).toBeNull()
  })

  it('leaves out the backup line when no snapshot was made during the session', async () => {
    vi.mocked(saveIpc.view).mockResolvedValue({
      profiles: [
        {
          profile: { gameId: 'g' },
          history: [{ state: 'available', createdAt: NOW - 600 * 60_000 }],
        },
      ],
    } as never)
    session(40)
    const again = mount()
    running.value = null
    again()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500)
    })
    const card = screen.getByRole('status', {
      name: 'Ashen Gate: your session',
    })
    expect(card).toHaveTextContent('+0 h 40 m')
    expect(card).not.toHaveTextContent('Backed up')
  })
})
