import type {
  LaunchStatus,
  LibraryItem,
  LibrarySort,
  SaveStatus,
} from '@/lib/ipc'

export const SORT_LABELS: Record<LibrarySort, string> = {
  recent: 'Recently played',
  name: 'Name',
  added: 'Recently added',
  playtime: 'Most played',
  rating: 'Your rating',
}

const SAVE_WORDS: Record<SaveStatus | 'missing', string> = {
  missing: 'Save folder missing',
  conflict: 'Save conflict',
  cloud: 'Cloud synced',
  backed_up: 'Backed up',
  local: 'Local only',
}

export function saveStatusWords(status: SaveStatus | 'missing') {
  return SAVE_WORDS[status]
}

/** Up to two initials from the words that start with a letter or digit ("Dust & Echoes" → DE). */
export function initials(title: string) {
  return title
    .split(/\s+/)
    .filter((word) => /^[\p{L}\p{N}]/u.test(word))
    .slice(0, 2)
    .map((word) => Array.from(word)[0]!.toLocaleUpperCase())
    .join('')
}

/** "42 min" under an hour, then whole hours ("31 h"). */
export function formatPlaytime(ms: number) {
  const minutes = Math.floor(ms / 60_000)
  if (minutes < 60) return `${minutes} min`
  return `${Math.floor(minutes / 60).toLocaleString()} h`
}

export function isInstalled(game: LibraryItem) {
  return game.installations.some(
    (installation) => installation.state === 'installed',
  )
}

/**
 * What can be done with a game right now: play it; nothing until its drive is connected; look for it (a game
 * no store manages whose files are gone); or install it from its store.
 */
export type Availability = 'ready' | 'away' | 'missing' | 'install'

export function availability(game: LibraryItem): Availability {
  const installed = game.installations.filter(
    (installation) => installation.state === 'installed',
  )
  if (installed.some((installation) => !installation.driveAway)) return 'ready'
  if (installed.length > 0) return 'away'
  return game.installations.length > 0 &&
    game.sources.length > 0 &&
    game.sources.every((source) => NO_STORE.has(source.sourceTypeId))
    ? 'missing'
    : 'install'
}
const NO_STORE = new Set(['manual', 'folder', 'emulation'])

const NOT_READY: Record<Exclude<Availability, 'ready'>, string> = {
  away: 'Drive not connected',
  missing: 'Not found',
  install: 'Not installed',
}

/** "Not installed", "Not found" or "Drive not connected"; null for a game that can be played. */
export function notReadyWords(game: LibraryItem) {
  const now = availability(game)
  return now === 'ready' ? null : NOT_READY[now]
}

/** A game only the user added (no store, no game folder). */
export function addedByYou(game: LibraryItem) {
  return (
    game.sources.length > 0 &&
    game.sources.every((source) => source.sourceTypeId === 'manual')
  )
}

/** A game no store manages: added by the user or found in a game folder. */
export function unlinked(game: LibraryItem) {
  return (
    game.sources.length > 0 &&
    game.sources.every(
      (source) =>
        source.sourceTypeId === 'manual' || source.sourceTypeId === 'folder',
    )
  )
}

/** The store a game shows first: the preferred one, else the first. */
export function storeLabel(game: LibraryItem) {
  return preferredSource(game)?.sourceLabel ?? null
}

/**
 * "Steam games", but "emulated games" for a source whose name already says games ("Emulated games"), never
 * "Emulated games games". Mid-sentence such a name is lower-cased; `start` keeps its capital.
 */
export function gamesOf(source: string, start = false) {
  if (!/\bgames$/i.test(source)) return `${source} games`
  return start ? source : source.charAt(0).toLowerCase() + source.slice(1)
}

/** The source a game is shown under: the one the person prefers, else its first. */
export function preferredSource(game: LibraryItem) {
  const preferred = game.sources.find(
    (source) => source.gameSourceId === game.preferredSourceId,
  )
  return preferred ?? game.sources[0]
}

type Closing = NonNullable<LaunchStatus['closing']>

/** What a game is doing right now, from SHADOW HUB's own launches. */
export type LaunchState =
  | { kind: 'starting'; statusId: string; closing?: Closing }
  | {
      kind: 'running'
      statusId: string
      startedAt: number | null
      closing?: Closing
    }
  | { kind: 'failed'; statusId: string; message: string }

const STARTING = new Set(['launching', 'waiting'])
const FAILED = new Set(['dispatch_failed', 'failed', 'timed_out'])

/** The latest launch of this game that still matters (active first, then the newest finished). */
export function launchStateFor(
  gameId: string,
  statuses: LaunchStatus[] | undefined,
): LaunchState | null {
  const status = statuses?.find((candidate) => candidate.gameId === gameId)
  if (!status) return null
  const closing = status.closing ? { closing: status.closing } : {}
  if (STARTING.has(status.state))
    return { kind: 'starting', statusId: status.id, ...closing }
  if (status.state === 'running')
    return {
      kind: 'running',
      statusId: status.id,
      startedAt: status.startedAt ?? null,
      ...closing,
    }
  if (FAILED.has(status.state))
    return { kind: 'failed', statusId: status.id, message: status.message }
  return null
}

export function minutesSince(startedAt: number | null, now: number) {
  return startedAt === null
    ? null
    : Math.max(0, Math.floor((now - startedAt) / 60_000))
}
