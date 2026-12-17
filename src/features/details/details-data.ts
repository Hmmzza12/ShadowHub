import { useQuery } from '@tanstack/react-query'
import { overviewIpc } from '@/lib/overview-ipc'
import { achievementIpc } from '@/lib/achievement-ipc'
import { artMatchIpc } from '@/lib/art-match-ipc'
import { cloudIpc } from '@/lib/cloud-ipc'
import { extrasIpc, libraryIpc, playIpc, type GameInfo } from '@/lib/ipc'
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
/**
 * What a game page knows about the game. What was matched or typed comes first; the store's own
 * description, makers and release (B2) fill what is empty, never over it.
 */
export function gameFacts(
  details: GameDetails | undefined,
  info?: GameInfo | null,
) {
  const release = field(details, 'release_date')
  const times = field(details, 'completion_times') as
    CompletionTimes | undefined
  const summary = field(details, 'summary')
  const art = (kind: string) =>
    details?.artwork?.find(
      (artwork) =>
        artwork.kind === kind && artwork.selected && artwork.relativePath,
    )?.id ?? null
  const own = (text: unknown) =>
    typeof text === 'string' && text.trim() ? text : null
  const list = (own: string[], fallback: string[] | undefined) =>
    own.length ? own : (fallback ?? [])
  // The store writes its release date as text in the PC's language; it is a date only when it parses.
  const stored = info?.releaseDate ? new Date(info.releaseDate) : null
  const origin = details?.fields?.find(
    (candidate) => candidate.fieldName === 'summary',
  )
  return {
    summary: own(summary) ?? info?.description ?? null,
    /** Where the description comes from, in words: "Steam", "Epic Games", "IGDB", or "you". */
    summarySource: own(summary)
      ? origin?.providerId
        ? origin.providerId === 'igdb'
          ? 'IGDB'
          : origin.providerId
        : 'you'
      : info?.description
        ? (info.source ?? null)
        : null,
    developers: list(strings(field(details, 'developers')), info?.developers),
    publishers: list(strings(field(details, 'publishers')), info?.publishers),
    genres: list(strings(field(details, 'genres')), info?.genres),
    // IGDB stores the release as Unix seconds.
    releaseDate:
      typeof release === 'number'
        ? new Date(release * 1000)
        : stored && !Number.isNaN(stored.getTime())
          ? stored
          : null,
    /** The store's own words for the date when they are not a date this page can read. */
    releaseText:
      typeof release !== 'number' &&
      info?.releaseDate &&
      (!stored || Number.isNaN(stored.getTime()))
        ? info.releaseDate
        : null,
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
    /** The active save folder's first root (Settings redesign: shown on the Saves card). */
    activeRoot: profiles.find((view) => view.profile.active)?.roots[0] ?? null,
    /** The last backup was skipped: the saves are over the size limit per game. */
    sizeSkip:
      (saves.data?.sizeSkips ?? []).find((skip) =>
        profiles.some(
          (view) => view.profile.active && view.profile.id === skip.profileId,
        ),
      ) ?? null,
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
  // Unlock toasts come from the app-wide unlock watcher (Round 3A), for every game, page open or not.
  return query
}

/** The store's description, makers and release (B2), kept a week by the backend; the page asks. */
export function useGameInfo(gameId: string) {
  return useQuery({
    queryKey: ['game-info', gameId],
    queryFn: () => extrasIpc.info(gameId),
    retry: false,
    staleTime: 10 * 60_000,
  })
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

/** The store page's trailers, screenshots, requirements and languages (D101), kept by the backend for a few days. */
export function useGameOverview(gameId: string) {
  return useQuery({
    queryKey: ['overview', gameId],
    queryFn: () => overviewIpc.get(gameId),
    retry: false,
    staleTime: 10 * 60_000,
  })
}

/** Which Steam game this game is (a game not looked up yet is looked up when its page opens). */
export function useStoreMatch(gameId: string) {
  return useQuery({
    queryKey: ['art-match', 'status', gameId],
    queryFn: () => artMatchIpc.status(gameId),
    retry: false,
    staleTime: 60_000,
  })
}

/** People playing it right now on Steam, asked again after ten minutes while the page is open. */
export function usePlayers(gameId: string) {
  return useQuery({
    queryKey: ['players', gameId],
    queryFn: () => extrasIpc.players(gameId),
    retry: false,
    staleTime: 10 * 60_000,
  })
}
