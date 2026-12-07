import { useEffect, useRef } from 'react'
import type { AchievementDetails } from '@/lib/achievement-ipc'
import { LOCAL_STEAM_PROVIDER } from './achievement-model'

/** A page that reads Steam's own files again when it opens, when the last read is older than this. */
export const REREAD_AFTER_MS = 10 * 60_000

/**
 * Steam's own files cost nothing to read, so a page opened on a Steam game reads them again when the
 * last read is old and shows what the game has just done. Once per game per mount.
 */
export function useAchievementReread(
  gameId: string,
  data: AchievementDetails | undefined,
  reread: () => void,
) {
  const done = useRef<string | null>(null)
  useEffect(() => {
    if (!data || done.current === gameId) return
    if (data.providerId !== LOCAL_STEAM_PROVIDER) return
    const available = data.providers.some(
      (provider) =>
        provider.id === LOCAL_STEAM_PROVIDER &&
        (provider.availability === 'available' ||
          provider.availability === 'degraded'),
    )
    const last = data.sync?.lastAttemptAt ?? 0
    if (!available || Date.now() - last < REREAD_AFTER_MS) return
    done.current = gameId
    reread()
  }, [data, gameId, reread])
}
