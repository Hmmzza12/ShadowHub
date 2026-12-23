import { invoke } from '@tauri-apps/api/core'

export interface CouchSettings {
  startupFullscreen: boolean
  deadzone: number
  bindingsJson: string
  allowUnmapped: boolean
  /** TV Home layout; null follows the theme (D44). */
  tvLayout: TvLayout | null
  /** TV Library style; null follows the theme. */
  tvLibraryStyle: TvLibraryStyle | null
  /** Controller rumble; always off while a game runs and in performance mode. */
  rumble: boolean
  /** The top bar: a centred icon bar or text tabs; null follows the theme (D103). */
  tvTopBar: TvTopBar | null
  /** Spotlight: the focused tile opens to a landscape picture. */
  tvLandscapeFocus: boolean
  /** Shadow Mode opens by itself when a controller is connected. */
  openOnConnect: boolean
  /** Shadow Mode: a game's trailer plays, without sound, behind its page after a moment. */
  backgroundTrailers: boolean
}
export type TvTopBar = 'icons' | 'tabs'
export type TvLayout = 'spotlight' | 'rows' | 'inspector' | 'shelf' | 'wall'
export type TvLibraryStyle = 'portrait' | 'landscape'
export const defaultCouchSettings: CouchSettings = {
  startupFullscreen: false,
  deadzone: 0.3,
  bindingsJson: '[0,1,2,3,4,5,6,7,9,8]',
  allowUnmapped: false,
  tvLayout: null,
  tvLibraryStyle: null,
  rumble: true,
  tvTopBar: null,
  tvLandscapeFocus: true,
  openOnConnect: true,
  backgroundTrailers: true,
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
