import type { ToastInput } from '@/features/feedback/toast-queue'
import type { UnlockNotice } from '@/lib/achievement-ipc'

/** The window event that says the backend found new unlocks (`shadow:changed` "achievements"). */
export const UNLOCKS_EVENT = 'shadow:achievement-unlocks'

/** A tenth of players or fewer: rare; a hundredth or fewer: ultra-rare (design 10). */
export const RARE_PERCENT = 10
export const ULTRA_RARE_PERCENT = 1

/** More than this many at once in one game collapse into one toast. */
const COLLAPSE_OVER = 3

export function unlockTitle(percent: number | null): string {
  if (percent !== null && percent <= ULTRA_RARE_PERCENT)
    return 'Ultra-rare achievement unlocked'
  if (percent !== null && percent <= RARE_PERCENT)
    return 'Rare achievement unlocked'
  return 'Achievement unlocked'
}

function isRare(percent: number | null) {
  return percent !== null && percent <= RARE_PERCENT
}

/**
 * The toasts for one game's new unlocks: one each, titled by rarity, or one summary when there are
 * more than three ("5 new achievements in Celeste"), golden when any of them is rare.
 */
export function unlockToasts(notice: UnlockNotice): ToastInput[] {
  const { items, gameTitle } = notice
  if (items.length === 0) return []
  if (items.length > COLLAPSE_OVER) {
    const rare = items.some((item) => isRare(item.globalPercent))
    return [
      {
        title: `${items.length} new achievements in ${gameTitle}`,
        variant: 'achievement',
        kind: rare ? 'rare' : 'achievement',
        duration: 4000,
      },
    ]
  }
  return items.map((item) => ({
    title: unlockTitle(item.globalPercent),
    detail: `${item.name} · ${gameTitle}`,
    variant: 'achievement',
    kind: isRare(item.globalPercent) ? 'rare' : 'achievement',
    duration: 4000,
  }))
}

/** The toast for an achievement the person ticked themselves: never a rarity title. */
export function tickToast(name: string, gameTitle?: string): ToastInput {
  return {
    title: 'Achievement unlocked',
    detail: gameTitle ? `${name} · ${gameTitle}` : name,
    variant: 'achievement',
    kind: 'achievement',
    duration: 4000,
  }
}

export interface UnlockAnnouncer {
  /** Asks the backend for new unlocks and shows them (now, or once SHADOW HUB is visible). */
  pull: () => Promise<void>
  /** Shows what waited while SHADOW HUB was hidden. */
  flush: () => void
}

/**
 * Unlocks wait while the window is hidden or minimised and show once it is visible again, oldest
 * first; each toast plays the chime of its kind (golden for rare and ultra-rare).
 */
export function createUnlockAnnouncer({
  take,
  show,
  sound,
  visible,
}: {
  take: () => Promise<UnlockNotice[]>
  show: (toast: ToastInput) => void
  sound: (kind: 'achievement' | 'rare') => void
  visible: () => boolean
}): UnlockAnnouncer {
  let waiting: ToastInput[] = []
  let pulling = false
  const flush = () => {
    if (!visible() || waiting.length === 0) return
    const now = waiting
    waiting = []
    sound(now.some((toast) => toast.kind === 'rare') ? 'rare' : 'achievement')
    for (const toast of now) show(toast)
  }
  return {
    flush,
    pull: async () => {
      if (pulling) return
      pulling = true
      try {
        const notices = await take()
        waiting = [...waiting, ...notices.flatMap(unlockToasts)]
      } catch {
        // Nothing to show: the next refresh announces again.
      } finally {
        pulling = false
      }
      flush()
    },
  }
}
