import { useEffect, useRef } from 'react'
import type { AchievementDetails } from '@/lib/achievement-ipc'
import {
  KEYED_STEAM_PROVIDER,
  LOCAL_STEAM_PROVIDER,
  PUBLIC_STEAM_PROVIDER,
} from './achievement-model'

/** A page that reads Steam's own files again when it opens, when the last read is older than this. */
export const REREAD_AFTER_MS = 10 * 60_000
/** Steam's public list hardly changes, and our Cloud keeps it for a week. One that failed is asked for sooner. */
export const REREAD_LIST_AFTER_MS = 7 * 86_400_000

/**
 * Steam's own files cost nothing to read, so a page opened on a Steam game reads them again when the
 * last read is old and shows what the game has just done. Once per game per mount. The key's list is
 * read here only when it never was (a game just matched to Steam); after that the background does it.
 */
export function useAchievementReread(
  gameId: string,
  data: AchievementDetails | undefined,
  reread: () => void,
) {
  const done = useRef<string | null>(null)
  useEffect(() => {
    if (!data || done.current === gameId) return
    const firstKeyedRead =
      data.providerId === KEYED_STEAM_PROVIDER &&
      !data.items.length &&
      !data.sync?.lastAttemptAt
    const publicList = data.providerId === PUBLIC_STEAM_PROVIDER
    if (
      data.providerId !== LOCAL_STEAM_PROVIDER &&
      !publicList &&
      !firstKeyedRead
    )
      return
    const available = data.providers.some(
      (provider) =>
        provider.id === data.providerId &&
        (provider.availability === 'available' ||
          provider.availability === 'degraded'),
    )
    const last = data.sync?.lastAttemptAt ?? 0
    // An empty answer is not kept a week: the game may have been matched to the wrong page.
    const keep =
      publicList && data.items.length && data.sync?.completeness === 'complete'
        ? REREAD_LIST_AFTER_MS
        : REREAD_AFTER_MS
    if (!available || Date.now() - last < keep) return
    done.current = gameId
    reread()
  }, [data, gameId, reread])
}

/** Looks again this often, and at most this many times, while the pictures are still arriving. */
const ICON_POLL_MS = 4000
const ICON_POLL_TRIES = 45

/** Whether an achievement of a Steam game still has no picture for the state it is in. */
export function iconsMissing(data: AchievementDetails | undefined) {
  if (!data?.items.length) return false
  if (
    data.providerId !== LOCAL_STEAM_PROVIDER &&
    data.providerId !== KEYED_STEAM_PROVIDER &&
    data.providerId !== PUBLIC_STEAM_PROVIDER
  )
    return false
  return data.items.some(
    (item) =>
      !(item.state === 'unlocked'
        ? item.iconPath
        : (item.iconLockedPath ?? item.iconPath)),
  )
}

/**
 * The list of a Steam game is stored at once and its pictures are fetched in the background, a few a
 * second (a game can have hundreds): until each shown achievement has its picture the page looks again
 * every few seconds, for about three minutes.
 */
export function useIconsArriving(
  data: AchievementDetails | undefined,
  refetch: () => unknown,
) {
  const missing = iconsMissing(data)
  useEffect(() => {
    if (!missing) return
    let tries = 0
    const timer = window.setInterval(() => {
      tries += 1
      if (tries > ICON_POLL_TRIES) window.clearInterval(timer)
      else void refetch()
    }, ICON_POLL_MS)
    return () => window.clearInterval(timer)
  }, [missing, refetch])
}
