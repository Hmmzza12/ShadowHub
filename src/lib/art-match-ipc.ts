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
  /** The year it came out, when it is known. */
  year?: number | null
}

/**
 * How a game stands with Steam's store: "steam" (a Steam game), "unsupported" (an emulated game), "unchecked",
 * "auto" (matched on its own), "user" (the person chose), "none" (not on Steam), "unsure" (the page asks), "nothing".
 */
export type StoreMatchState =
  | 'steam'
  | 'unsupported'
  | 'unchecked'
  | 'auto'
  | 'user'
  | 'none'
  | 'unsure'
  | 'nothing'
export interface StoreMatch {
  state: StoreMatchState
  linked: StoreCandidate | null
  /** When unsure: the game to ask about. */
  suggestion: StoreCandidate | null
  checkedAt: number | null
}

/** What is known of a game's match: the one its pictures came from, and the others that were close. */
export interface ArtMatch {
  linked: StoreCandidate | null
  candidates: StoreCandidate[]
}

export const artMatchIpc = {
  /** The game's match; one not looked up yet is looked up now (never while a game runs). */
  status: (gameId: string) =>
    invoke<StoreMatch>('store_match_status', { gameId }),
  /** "Not on Steam": any match goes and nothing asks again; false looks the game up like a new one. */
  setSkipped: (gameId: string, skip: boolean) =>
    invoke<void>('art_match_set_skipped', { gameId, skip }),
  /** The game's page on Steam's store, in the default browser. */
  openStorePage: (appId: string) =>
    invoke<void>('art_match_open_store_page', { appId }),
  /** A search for this title on Epic's store, in the default browser. Nothing is fetched. */
  openEpicSearch: (title: string) =>
    invoke<void>('open_epic_store_search', { title }),
  candidates: (gameId: string) =>
    invoke<ArtMatch>('art_match_candidates', { gameId }),
  /** Steam's store, searched by name. */
  search: (term: string) =>
    invoke<StoreCandidate[]>('art_match_search', { term }),
  /** The person chose which game it is: its pictures are used (never over the person's own). Returns the kinds filled. */
  link: (gameId: string, appId: string, title: string, image: string | null) =>
    invoke<number>('art_match_link', { gameId, appId, title, image }),
}
