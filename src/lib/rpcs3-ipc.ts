import { invoke } from '@tauri-apps/api/core'
import type { AchievementDetails } from './achievement-ipc'

/** RPCS3 on this PC: its folder (found or chosen), whether its trophies are read, how many lists it keeps. */
export interface Rpcs3Status {
  folder: string | null
  found: boolean
  enabled: boolean
  trophyLists: number
}

/** A trophy list RPCS3 keeps (one per PS3 game played in it). */
export interface TrophyListChoice {
  id: string
  title: string | null
}

/** How a game's trophy list was found: by title id, by name, picked by the person, or "none". */
export interface TrophyMatch {
  npCommId: string | null
  method: 'title_id' | 'name' | 'user' | 'none' | null
}

export const RPCS3_QUERY = ['settings', 'rpcs3'] as const
export const RPCS3_PROVIDER = 'rpcs3-trophies'

export const rpcs3Ipc = {
  status: () => invoke<Rpcs3Status>('rpcs3_status'),
  save: (folder: string | null, enabled: boolean) =>
    invoke<Rpcs3Status>('rpcs3_save', { folder, enabled }),
  trophyLists: () => invoke<TrophyListChoice[]>('rpcs3_trophy_lists'),
  trophyMatch: (gameId: string) =>
    invoke<TrophyMatch>('rpcs3_trophy_match', { gameId }),
  /** "auto" finds it on its own again, "none" means the game has no trophies, else a list id. */
  chooseTrophyList: (gameId: string, choice: string) =>
    invoke<AchievementDetails>('rpcs3_choose_trophy_list', { gameId, choice }),
}
