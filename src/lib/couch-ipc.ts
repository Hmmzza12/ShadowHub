import { invoke } from '@tauri-apps/api/core'

export interface CouchSettings {
  startupFullscreen: boolean
  deadzone: number
  bindingsJson: string
  allowUnmapped: boolean
}
export const defaultCouchSettings: CouchSettings = {
  startupFullscreen: false,
  deadzone: 0.3,
  bindingsJson: '[0,1,2,3,4,5,6,7,9,8]',
  allowUnmapped: false,
}
export const couchIpc = {
  state: () =>
    invoke<{ preferences: CouchSettings; fullscreen: boolean }>(
      'display_state',
    ),
  fullscreen: (fullscreen: boolean) =>
    invoke<boolean>('set_couch_fullscreen', { fullscreen }),
  save: (settings: CouchSettings) =>
    invoke<CouchSettings>('save_couch_settings', { settings }),
}
