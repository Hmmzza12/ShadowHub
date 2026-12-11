import { invoke } from '@tauri-apps/api/core'

/** How one game is started (Game properties › Launch, D97). */
export interface LaunchSettings {
  /** Extra words added when the game starts. */
  launchOptions: string
  /** The folder the game starts from; null is the program's own folder. */
  startIn: string | null
  runAsAdmin: boolean
  /** SHADOW HUB goes to the tray while the game is played. */
  closeToTray: boolean
}

export const defaultLaunchSettings: LaunchSettings = {
  launchOptions: '',
  startIn: null,
  runAsAdmin: false,
  closeToTray: false,
}

export const launchSettingsIpc = {
  get: (gameId: string) =>
    invoke<LaunchSettings>('launch_settings_get', { gameId }),
  save: (gameId: string, settings: LaunchSettings) =>
    invoke<void>('launch_settings_save', { gameId, settings }),
}
