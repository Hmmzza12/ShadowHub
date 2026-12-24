import { invoke } from '@tauri-apps/api/core'

export type HintStyle = 'auto' | 'xbox' | 'playstation' | 'keyboard'
export type LaunchWindow = 'stay' | 'minimize'
export type SoundWhere = 'tv' | 'everywhere'
/** D61: Aurora's two palettes, Graphite (dark) and Silver (light). */
export type AuroraPalette = 'graphite' | 'silver'
/** D65: what Glass shows behind its panels on the desktop, and how much of it shows through. */
export type GlassBackground = 'art' | 'desktop'
export type LibraryTiles = 'clean' | 'detailed'
export type GlassStrength = 'calm' | 'strong'

/** This PC's interface preferences (Settings, 5.7). Not synced to Cloud. */
export interface UiPreferences {
  /** "Reduce motion: Off": animate even when Windows asks for less motion. */
  motionIgnoreSystem: boolean
  performanceMode: boolean
  /** TV: A opens a game's details; off, A plays and X opens details. */
  openDetailsFirst: boolean
  hintStyle: HintStyle
  holdPowerMenu: boolean
  /** What the window does when a game starts (D39). */
  launchWindowDesktop: LaunchWindow
  launchWindowTv: LaunchWindow
  /** D67: interface sounds, one small audio file played with Howler.js (Settings › Sound). */
  soundEnabled: boolean
  soundVolume: number
  soundWhere: SoundWhere
  /** D53: the full sidebar stays open over the content; off, the slim rail is shown. */
  sidebarPinned: boolean
  /** D56: Studio's player bar (the last game, Play, story progress, saves). */
  playerBar: boolean
  /** D61: which Aurora palette this PC uses. */
  auroraPalette: AuroraPalette
  /** D65: Glass's background on the desktop (TV mode always uses the game's art). */
  glassBackground: GlassBackground
  glassStrength: GlassStrength
  /** D66: the short logo plays every time the app starts. */
  startupAnimation: boolean
  /** D68: library tiles are cover art only (clean) or have a slim strip under the art (detailed, where new users start). */
  libraryTiles: LibraryTiles
  /** A game's own logo stands in for its name on its page and in the library's side panel. */
  gameLogos: boolean
}

export const defaultUiPreferences: UiPreferences = {
  motionIgnoreSystem: true,
  performanceMode: false,
  openDetailsFirst: true,
  hintStyle: 'auto',
  holdPowerMenu: true,
  launchWindowDesktop: 'stay',
  launchWindowTv: 'minimize',
  soundEnabled: true,
  soundVolume: 60,
  soundWhere: 'tv',
  sidebarPinned: false,
  playerBar: true,
  auroraPalette: 'graphite',
  glassBackground: 'art',
  glassStrength: 'calm',
  startupAnimation: true,
  libraryTiles: 'detailed',
  gameLogos: true,
}

export const uiIpc = {
  get: () => invoke<UiPreferences>('ui_preferences'),
  save: (preferences: UiPreferences) =>
    invoke<UiPreferences>('save_ui_preferences', { preferences }),
  /** Whether this PC still shows the welcome (onboarding, 5.9). */
  onboarding: () => invoke<OnboardingState>('onboarding_state'),
  setOnboarding: (state: OnboardingState) =>
    invoke<OnboardingState>('set_onboarding_state', { state }),
  /** Developer options (Settings › System): shows Extensions and Save rules. */
  developerOptions: () => invoke<boolean>('developer_options'),
  setDeveloperOptions: (on: boolean) =>
    invoke<boolean>('set_developer_options', { on }),
}
export type OnboardingState = 'pending' | 'done'
export const ONBOARDING_KEY = ['onboarding'] as const
