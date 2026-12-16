import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { ToastViewport } from '@/components/feedback/toast-viewport'
import { createUnlockAnnouncer } from '@/features/achievements/unlock-toasts'
import {
  createToastQueue,
  type ToastInput,
} from '@/features/feedback/toast-queue'

const notice = (count: number, globalPercent: number | null = 40) => ({
  gameId: 'g',
  gameTitle: 'Celeste',
  items: Array.from({ length: count }, (_, i) => ({
    id: String(i),
    name: `Feat ${i}`,
    globalPercent,
    iconPath: null,
  })),
})

describe('the achievement unlock card (D54, app-wide since Round 3A)', () => {
  it('shows each new unlock titled by rarity, sums up more than three, and waits while hidden', async () => {
    const shown: ToastInput[] = []
    const take = vi.fn()
    let visible = true
    const announcer = createUnlockAnnouncer({
      take,
      show: (toast) => shown.push(toast),
      sound: () => {},
      visible: () => visible,
    })
    take.mockResolvedValueOnce([notice(1), notice(1, 5), notice(1, 0.5)])
    await announcer.pull()
    expect(shown.map((toast) => toast.title)).toEqual([
      'Achievement unlocked',
      'Rare achievement unlocked',
      'Ultra-rare achievement unlocked',
    ])
    visible = false
    take.mockResolvedValueOnce([notice(5)])
    await announcer.pull()
    expect(shown).toHaveLength(3)
    visible = true
    announcer.flush()
    expect(shown[3]!.title).toBe('5 new achievements in Celeste')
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
