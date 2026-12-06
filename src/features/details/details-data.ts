import { useEffect, useRef } from 'react'
import { useQuery } from '@tanstack/react-query'
import { toasts } from '@/features/feedback/toast-queue'
import { achievementIpc } from '@/lib/achievement-ipc'
import { cloudIpc } from '@/lib/cloud-ipc'
import { extrasIpc, libraryIpc, playIpc } from '@/lib/ipc'
import { metadataIpc, type GameDetails } from '@/lib/metadata-ipc'
import { saveIpc } from '@/lib/save-ipc'

/** The game as the library shows it (sources, installs, save status, play time). */
export function useGame(gameId: string) {
  return useQuery({
    queryKey: ['library', 'game', gameId],
    queryFn: async () =>
      (await libraryIpc.page(0, 1, `game:${gameId}`)).items[0] ?? null,
    retry: false,
  })
}

export function useGameMetadata(gameId: string) {
  return useQuery({
    queryKey: ['metadata', 'details', gameId],
    queryFn: () => metadataIpc.details(gameId),
    retry: false,
    staleTime: 60_000,
  })
}

function field(details: GameDetails | undefined, name: string): unknown {
  const value = details?.fields?.find(
    (candidate) => candidate.fieldName === name,
  )?.valueJson
  if (!value) return undefined
  try {
    return JSON.parse(value) as unknown
  } catch {
    return undefined
  }
}

const strings = (value: unknown) =>
  Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : []

export interface CompletionTimes {
  mainMinutes?: number
  extrasMinutes?: number
  completionistMinutes?: number
  source: string
}

/** The facts the details screens read from metadata; anything missing is simply absent. */
export function gameFacts(details: GameDetails | undefined) {
  const release = field(details, 'release_date')
  const times = field(details, 'completion_times') as
    CompletionTimes | undefined
  const summary = field(details, 'summary')
  const art = (kind: string) =>
    details?.artwork?.find(
      (artwork) =>
        artwork.kind === kind && artwork.selected && artwork.relativePath,
    )?.id ?? null
  return {
    summary: typeof summary === 'string' ? summary : null,
    developers: strings(field(details, 'developers')),
    publishers: strings(field(details, 'publishers')),
    genres: strings(field(details, 'genres')),
    // IGDB stores the release as Unix seconds.
    releaseDate: typeof release === 'number' ? new Date(release * 1000) : null,
    completion: times && typeof times.source === 'string' ? times : null,
    heroId: art('hero'),
    logoId: art('logo'),
    coverId: art('cover'),
  }
}

export type GameFacts = ReturnType<typeof gameFacts>

/** This game's save backups on this PC and its Cloud copies. */
export function useSaveSummary(gameId: string) {
  const saves = useQuery({
    queryKey: ['saves', 'view', gameId],
    queryFn: () => saveIpc.view(gameId),
    retry: false,
  })
  const cloud = useQuery({
    queryKey: ['cloud', 'view'],
    queryFn: cloudIpc.view,
    retry: false,
    staleTime: 30_000,
  })
  const profiles = (saves.data?.profiles ?? []).filter(
    (view) => view.profile.gameId === gameId,
  )
  const snapshots = profiles.flatMap((view) =>
    view.history.filter((snapshot) => snapshot.state === 'available'),
  )
  const bindings = (cloud.data?.bindings ?? []).filter((binding) =>
    profiles.some((view) => view.profile.id === binding.profileId),
  )
  const synced = bindings.filter(
    (binding) => binding.enabled && binding.state === 'synced',
  )
  return {
    isPending: saves.isPending,
    profiles,
    activeProfile:
      profiles.find((view) => view.profile.active)?.profile ?? null,
    snapshotCount: snapshots.length,
    bytes: profiles.reduce((total, view) => total + view.bytes, 0),
    lastBackupAt: snapshots.reduce<number | null>(
      (latest, snapshot) =>
        latest === null || snapshot.createdAt > latest
          ? snapshot.createdAt
          : latest,
      null,
    ),
    lastSyncAt: synced.reduce<number | null>(
      (latest, binding) =>
        binding.lastSync !== null &&
        (latest === null || binding.lastSync > latest)
          ? binding.lastSync
          : latest,
      null,
    ),
    conflict: bindings.some((binding) => binding.state === 'conflict'),
  }
}

export type SaveSummary = ReturnType<typeof useSaveSummary>

export function formatBytes(bytes: number) {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  if (bytes < 1024 ** 3) return `${Math.round(bytes / 1024 ** 2)} MB`
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`
}

/** "1 h 30 m", "2 h", "30 m": one session is short enough to show minutes. */
export function sessionLength(ms: number) {
  const minutes = Math.max(1, Math.round(ms / 60_000))
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  if (hours === 0) return `${rest} m`
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} m`
}

export function usePlaytime(gameId: string) {
  return useQuery({
    queryKey: ['playtime', gameId],
    queryFn: () => playIpc.time(gameId),
    retry: false,
  })
}

export function useAchievements(gameId: string) {
  const query = useQuery({
    queryKey: ['achievements', 'details', gameId],
    queryFn: () => achievementIpc.details(gameId),
    retry: false,
  })
  // D54: an achievement that unlocks while this game's page is open (a refresh after play) shows
  // as an unlock card. The first read of the list never does; only a later one that has more.
  const seen = useRef<Set<string> | null>(null)
  const items = query.data?.items
  useEffect(() => {
    if (!items) return
    const unlocked = items.filter((item) => item.state === 'unlocked')
    if (seen.current) {
      const fresh = unlocked.filter((item) => !seen.current!.has(item.id))
      if (fresh.length > 3)
        toasts.done({
          title: `${fresh.length} achievements unlocked`,
          variant: 'achievement',
        })
      else
        for (const item of fresh)
          toasts.done({
            title: 'Achievement unlocked',
            detail: item.name,
            variant: 'achievement',
          })
    }
    seen.current = new Set(unlocked.map((item) => item.id))
  }, [items])
  return query
}

/** Steam reviews and news (D30), cached by the backend; only the details page asks. */
export function useGameExtras(gameId: string) {
  return useQuery({
    queryKey: ['extras', gameId],
    queryFn: () => extrasIpc.get(gameId),
    retry: false,
    staleTime: 10 * 60_000,
  })
}

/** "Very Positive" → "Very positive". */
export function sentenceCase(text: string) {
  return text.charAt(0).toUpperCase() + text.slice(1).toLowerCase()
}
