import { invoke } from '@tauri-apps/api/core'

/** This copy of SHADOW HUB (Settings › System & updates, About). */
export interface AppAbout {
  version: string
  /** A portable.txt next to the program keeps the data beside it. */
  portable: boolean
  dataFolder: string
  /** "beta" for the friends' build (no Cloud), otherwise "standard". */
  edition: string
}

export const appIpc = {
  about: () => invoke<AppAbout>('app_about'),
  /** Shows this copy's data folder in File Explorer. */
  openDataFolder: () => invoke<void>('open_data_folder'),
}
