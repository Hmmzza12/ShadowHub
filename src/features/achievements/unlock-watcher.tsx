import { useEffect } from 'react'
import { achievementIpc } from '@/lib/achievement-ipc'
import { toasts } from '@/features/feedback/toast-queue'
import { playSound } from '@/features/sound/engine'
import { createUnlockAnnouncer, UNLOCKS_EVENT } from './unlock-toasts'

/**
 * App-wide unlock toasts (Round 3A): whenever the backend reads achievements (the background passes,
 * after a session, a refresh) and finds unlocks it never announced, for any game, including games
 * started from Steam, they show here. They wait while SHADOW HUB is hidden.
 */
export function UnlockWatcher() {
  useEffect(() => {
    const announcer = createUnlockAnnouncer({
      take: achievementIpc.takeUnlocks,
      show: (toast) => toasts.done(toast),
      sound: playSound,
      visible: () => document.visibilityState !== 'hidden',
    })
    const pull = () => void announcer.pull()
    const shown = () => announcer.flush()
    window.addEventListener(UNLOCKS_EVENT, pull)
    document.addEventListener('visibilitychange', shown)
    window.addEventListener('focus', shown)
    // Unlocks found before this page was ready.
    pull()
    return () => {
      window.removeEventListener(UNLOCKS_EVENT, pull)
      document.removeEventListener('visibilitychange', shown)
      window.removeEventListener('focus', shown)
    }
  }, [])
  return null
}
