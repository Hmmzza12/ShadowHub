import { invoke } from '@tauri-apps/api/core'

/** A game on Steam a title may be, for the person to choose from (D95). */
export interface StoreCandidate {
  appId: string
  title: string
  /** How alike its title is to the game's, 0 to 1. */
  score: number
  /** A small picture of it on Steam's own picture host. */
  image: string | null
  /** Its pictures are the ones the game has. */
  linked: boolean
}

/** What is known of a game's match: the one its pictures came from, and the others that were close. */
export interface ArtMatch {
  linked: StoreCandidate | null
  candidates: StoreCandidate[]
}

export const artMatchIpc = {
  /** Whether the game is left out of automatic matching ("Don't match this game"). */
  skipped: (gameId: string) => invoke<boolean>('art_match_skipped', { gameId }),
  setSkipped: (gameId: string, skip: boolean) =>
    invoke<void>('art_match_set_skipped', { gameId, skip }),
  /** The game's page on Steam's store, in the default browser. */
  openStorePage: (appId: string) =>
    invoke<void>('art_match_open_store_page', { appId }),
  candidates: (gameId: string) =>
    invoke<ArtMatch>('art_match_candidates', { gameId }),
  /** Steam's store, searched by name. */
  search: (term: string) =>
    invoke<StoreCandidate[]>('art_match_search', { term }),
  /** The person chose which game it is: its pictures are used (never over the person's own). Returns the kinds filled. */
  link: (gameId: string, appId: string, title: string, image: string | null) =>
    invoke<number>('art_match_link', { gameId, appId, title, image }),
}
