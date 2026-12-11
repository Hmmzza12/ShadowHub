import { invoke } from '@tauri-apps/api/core'

/** One program of a game's folder, as the folder scan ranked it (D80). */
export interface ExecutableChoice {
  /** The game's folder association this program belongs to. */
  associationId: string
  path: string
  /** 1 is the best guess. */
  rank: number
  sizeBytes: number
  hasIcon: boolean
  /** The program the person picked. */
  chosen: boolean
  /** What Play starts when nothing is picked: the best-ranked. */
  recommended: boolean
}

/** A program of the folder that is never offered as the game, and why ("crash handler", "uninstaller"). */
export interface SkippedProgram {
  path: string
  reason: string
}

export const executableIpc = {
  /** The programs of a folder game, best first (empty for a game with no folder scan). */
  list: (gameId: string) =>
    invoke<ExecutableChoice[]>('game_executables', { gameId }),
  /** The programs left out, and why. */
  skipped: (gameId: string) =>
    invoke<SkippedProgram[]>('game_skipped_programs', { gameId }),
  /** Remembers the program that starts the game; null goes back to the best guess. */
  choose: (associationId: string, path: string | null) =>
    invoke<void>('choose_game_executable', { associationId, path }),
}
