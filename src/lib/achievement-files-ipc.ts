import { invoke } from '@tauri-apps/api/core'

/** A folder with local achievement files on this PC (generic label, never a tool's name). */
export interface AchievementFileFolder {
  label: string
  path: string
  /** How many games (Steam app folders) it holds. */
  apps: number
  /** Added by the person with "Add a folder…" (it can be removed). */
  added: boolean
  /** False when an added folder can't be reached now; its unlocks are kept. */
  available?: boolean
}

/** Settings › Advanced › Local achievement files. */
export interface AchievementFilesStatus {
  enabled: boolean
  folders: AchievementFileFolder[]
  lastReadAt: number | null
}

export const ACHIEVEMENT_FILES_QUERY = [
  'settings',
  'achievement-files',
] as const

export const achievementFilesIpc = {
  status: () => invoke<AchievementFilesStatus>('achievement_files_status'),
  setEnabled: (enabled: boolean) =>
    invoke<AchievementFilesStatus>('achievement_files_set_enabled', {
      enabled,
    }),
  addFolder: (path: string) =>
    invoke<AchievementFilesStatus>('achievement_files_add_folder', { path }),
  removeFolder: (path: string) =>
    invoke<AchievementFilesStatus>('achievement_files_remove_folder', {
      path,
    }),
  /** The game's local setup saves the game but isn't recording its achievements. */
  notRecording: (gameId: string) =>
    invoke<boolean>('achievement_files_not_recording', { gameId }),
  readNow: () => invoke<AchievementFilesStatus>('achievement_files_read_now'),
}
