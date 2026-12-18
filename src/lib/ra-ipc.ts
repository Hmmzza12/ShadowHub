import { invoke } from '@tauri-apps/api/core'
import type { AchievementDetails } from './achievement-ipc'

/** RetroAchievements on this PC: never the key itself. */
export interface RaStatus {
  state: 'connected' | 'not_connected' | 'unavailable'
  username: string | null
  connectedAt: number | null
  checkedAt: number | null
}

/** Which RetroAchievements game a library game is, and how that was found. */
export interface RaMatch {
  raGameId: number | null
  raTitle: string | null
  method: 'hash' | 'name' | 'user' | 'none' | null
}

export interface RaCandidate {
  id: number
  title: string
  achievements: number
}

export const RA_QUERY = ['settings', 'retroachievements'] as const
export const RA_PROVIDER = 'retro-achievements'

export const raIpc = {
  status: () => invoke<RaStatus>('ra_status'),
  /** Checks the username and key with RetroAchievements, then keeps them in Windows Credential Manager. */
  connect: (username: string, key: string) =>
    invoke<RaStatus>('ra_connect', { username, key }),
  disconnect: () => invoke<RaStatus>('ra_disconnect'),
  match: (gameId: string) => invoke<RaMatch>('ra_match', { gameId }),
  search: (gameId: string, query: string) =>
    invoke<RaCandidate[]>('ra_search', { gameId, query }),
  /** "auto" matches on its own again, "none" means no RetroAchievements game, else a game id. */
  choose: (gameId: string, choice: string) =>
    invoke<AchievementDetails>('ra_choose_match', { gameId, choice }),
  /** Fixed pages: the settings page with the web API key, and the emulators with RetroAchievements built in. */
  openKeyPage: () =>
    invoke<void>('open_key_help', { service: 'retroachievements' }),
  openEmulatorsPage: () =>
    invoke<void>('open_key_help', { service: 'retroachievements-emulators' }),
}

const MATCH_WORDS: Record<string, string> = {
  hash: 'matched by hash',
  name: 'matched by name',
  user: 'picked by you',
}

export const raMatchQuery = (gameId: string) =>
  ['retroachievements', 'match', gameId] as const

/** Which RetroAchievements game this one is, in words; null while not matched. */
export function raMatchWords(match: RaMatch | undefined): string | null {
  if (!match?.method) return null
  if (match.method === 'none')
    return 'You said this game has no RetroAchievements set.'
  return `Matched to “${match.raTitle ?? `game ${match.raGameId}`}” on RetroAchievements · ${MATCH_WORDS[match.method] ?? ''}`
}
