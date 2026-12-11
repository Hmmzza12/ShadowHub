import { invoke } from '@tauri-apps/api/core'

/** Which animation plays when SHADOW HUB starts (D104). */
export type LaunchStyle = 'hexfold' | 'warp' | 'off'

export interface LaunchPrefs {
  style: LaunchStyle
  /** The launch sound; on by default. */
  sound: boolean
  /** The first-launch intro has played on this install. */
  introSeen: boolean
}

export const launchIpc = {
  get: () => invoke<LaunchPrefs>('launch_prefs_get'),
  save: (style: LaunchStyle, sound: boolean) =>
    invoke<void>('launch_prefs_save', { style, sound }),
  introSeen: () => invoke<void>('launch_intro_seen'),
  /** `quiet`: started minimized or by Windows' start-up, so the launch animation makes no sound. */
  /** How many pictures a screen asked for were loaded (a log line in the program, numbers only). */
  trace: (what: string, loaded: number, total: number) =>
    invoke<void>('picture_trace', { what, loaded, total }),
  context: () => invoke<{ quiet: boolean }>('launch_context'),
}
