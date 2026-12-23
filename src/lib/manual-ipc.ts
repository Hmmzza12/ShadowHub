import { invoke } from '@tauri-apps/api/core'

/** One "added by you" entry, as Remove from library returns it for Undo. */
export interface ManualEntry {
  program: string
  title: string
}

/** Games added by the user, uninstalling games no store manages, and native Open dialogs. */
export const manualIpc = {
  /** Windows' Open dialog for a program (.exe); null when cancelled. */
  pickProgram: () => invoke<string | null>('pick_game_program'),
  /**
   * Windows' Open dialog for a PNG, JPEG or WebP image; null when cancelled. Rejects with the
   * reason (a sentence to show) when the picked image is over 20 MB or cannot be used.
   */
  pickCover: () => invoke<string | null>('pick_cover_image'),
  /** Windows' folder picker; null when cancelled. */
  pickFolder: (title?: string) =>
    invoke<string | null>('pick_folder', { title: title ?? null }),
  /** Adds a game by hand and returns its id. */
  add: (title: string, program: string, cover: string | null) =>
    invoke<string>('add_manual_game', { title, program, cover }),
  /**
   * Remove from library, for a game no store manages. A rescan does not bring it back. Returns
   * what `restore` needs to undo it.
   */
  remove: (gameId: string) =>
    invoke<ManualEntry[]>('remove_from_library', { gameId }),
  /** "Locate…": the game was moved and `program` is where it is now. It stays the same game. */
  locate: (gameId: string, program: string) =>
    invoke<void>('locate_manual_game', { gameId, program }),
  /** Undo for `remove`: the game is back as it was. */
  restore: (gameId: string, entries: ManualEntry[]) =>
    invoke<void>('restore_to_library', { gameId, entries }),
  /**
   * For a game no store manages: when it was added (Unix ms) and its program folder. Null for
   * store games.
   */
  addedFacts: (gameId: string) =>
    invoke<{ addedAt: number; folder: string | null } | null>(
      'game_added_facts',
      { gameId },
    ),
  /** The uninstaller the game registered with Windows, if it has one. */
  uninstaller: (gameId: string) =>
    invoke<{ displayName: string } | null>('game_uninstaller', { gameId }),
  /** Starts that uninstaller. */
  runUninstaller: (gameId: string) =>
    invoke<void>('run_game_uninstaller', { gameId, confirmed: true }),
}
