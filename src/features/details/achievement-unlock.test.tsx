import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  act,
  render,
  renderHook,
  screen,
  waitFor,
} from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ToastViewport } from '@/components/feedback/toast-viewport'
import { createToastQueue } from '@/features/feedback/toast-queue'
import { achievementIpc } from '@/lib/achievement-ipc'
import type { AchievementDetails } from '@/lib/achievement-ipc'

const queue = vi.hoisted(() => ({
  current: null as null | ReturnType<
    typeof import('@/features/feedback/toast-queue').createToastQueue
  >,
}))

vi.mock('@/features/feedback/toast-queue', async (original) => {
  const real =
    await original<typeof import('@/features/feedback/toast-queue')>()
  queue.current = real.createToastQueue()
  return { ...real, toasts: queue.current }
})

import { useAchievements } from './details-data'

const item = (id: string, name: string, state: 'locked' | 'unlocked') => ({
  id,
  name,
  description: '',
  hidden: false,
  state,
  evidenceKind: 'official' as const,
  userCorrected: false,
  unlockedAt: state === 'unlocked' ? 1 : null,
  globalPercent: 5,
  progressCurrent: null,
  progressTarget: null,
  iconPath: null,
  iconLockedPath: null,
})

function details(items: ReturnType<typeof item>[]): AchievementDetails {
  return {
    gameId: 'g',
    selectionMode: 'auto',
    providerId: 'steam',
    providerName: 'Steam',
    providerKind: 'official',
    providers: [],
    sync: null,
    total: items.length,
    unlocked: items.filter((i) => i.state === 'unlocked').length,
    completionPercent: 0,
    items,
    message: '',
  }
}

afterEach(() => vi.restoreAllMocks())

describe('the achievement unlock card (D54)', () => {
  it('stays quiet on the first read and shows a card for one that unlocks on a later read', async () => {
    const read = vi
      .spyOn(achievementIpc, 'details')
      .mockResolvedValueOnce(
        details([
          item('a', 'Ashbearer', 'locked'),
          item('b', 'Cartographer', 'unlocked'),
        ]),
      )
      .mockResolvedValue(
        details([
          item('a', 'Ashbearer', 'unlocked'),
          item('b', 'Cartographer', 'unlocked'),
        ]),
      )
    const client = new QueryClient()
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    )
    const hook = renderHook(() => useAchievements('g'), { wrapper })
    await waitFor(() => expect(hook.result.current.data).toBeDefined())
    expect(queue.current!.getSnapshot()).toHaveLength(0)
    await act(async () => {
      await hook.result.current.refetch()
    })
    expect(read).toHaveBeenCalledTimes(2)
    await waitFor(() => expect(queue.current!.getSnapshot()).toHaveLength(1))
    const shown = queue.current!.getSnapshot()
    expect(shown[0]).toMatchObject({
      title: 'Achievement unlocked',
      detail: 'Ashbearer',
      variant: 'achievement',
    })
    // The same list read again says nothing more.
    await act(async () => {
      await hook.result.current.refetch()
    })
    expect(queue.current!.getSnapshot()).toHaveLength(1)
  })

  it('draws an achievement toast as a card with a star, not the plain dot', () => {
    const own = createToastQueue()
    own.done({
      title: 'Achievement unlocked',
      detail: 'Ashbearer',
      variant: 'achievement',
    })
    own.done({ title: 'Backup complete' })
    const { container } = render(<ToastViewport queue={own} />)
    expect(container.querySelectorAll('.sh-toast--achievement')).toHaveLength(1)
    expect(container.querySelector('.sh-toast__star')).not.toBeNull()
    expect(screen.getByText('Backup complete')).toBeVisible()
  })
})
