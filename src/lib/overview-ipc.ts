import { invoke } from '@tauri-apps/api/core'

/** What Steam's store page says that the game page's Overview shows (D101). Only Steam's own picture and video hosts. */
export interface Trailer {
  name: string
  poster: string | null
  mp4: string | null
  webm: string | null
  /** A stream, for a trailer that has no plain file. */
  hls: string | null
}
export interface Screenshot {
  thumb: string
  full: string
}
export interface Requirement {
  label: string
  value: string
}
export interface Language {
  name: string
  text: boolean
  voice: boolean
}
export interface GameOverview {
  trailers: Trailer[]
  screenshots: Screenshot[]
  requirements: { minimum: Requirement[]; recommended: Requirement[] }
  languages: Language[]
  controller: 'full' | 'partial' | null
}

export const overviewIpc = {
  get: (gameId: string) =>
    invoke<GameOverview | null>('game_overview', { gameId }),
}
