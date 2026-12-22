import { invoke } from '@tauri-apps/api/core'

/** This copy of SHADOW HUB (Settings › System & updates, About). */
export interface AppAbout {
  version: string
  /** A portable.txt next to the program keeps the data beside it. */
  portable: boolean
  dataFolder: string
  /** "beta" for the friends' build (no Cloud), otherwise "standard". */
  edition: string
  /** Community pages: the names and addresses are kept in src-tauri/src/app_info.rs. */
  community?: { id: string; title: string; line: string }[]
}

export const appIpc = {
  about: () => invoke<AppAbout>('app_about'),
  /** Shows this copy's data folder in File Explorer. */
  openDataFolder: () => invoke<void>('open_data_folder'),
  /** Opens a community page in the browser, by its id. */
  openCommunity: (id: string) => invoke<void>('open_community_link', { id }),
}
