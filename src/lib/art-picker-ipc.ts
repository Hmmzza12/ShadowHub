import { invoke } from '@tauri-apps/api/core'

/** The picker's kinds: Cover (portrait), Wide (landscape), Background, Logo, Icon and Square (Round 3C). */
export type PickerKind = 'cover' | 'wide' | 'hero' | 'logo' | 'icon' | 'square'

/** One picture the artwork picker offers for a kind (D102). */
export interface PickerCandidate {
  /** Where it comes from: the Steam store (no key needed). */
  source: 'steam'
  /** The game on that source whose picture it is. */
  title: string
  /** Its address on the source's own picture host. */
  url: string
  /** It is the picture in use now. */
  current: boolean
}

export interface SgdbGame {
  id: number
  name: string
  year: number | null
}

/** One community picture on SteamGridDB. */
export interface SgdbImage {
  id: number
  url: string
  thumb: string
  width: number
  height: number
  mime: string
  style: string | null
  animated: boolean
  score: number
  upvotes: number
  /** At or above the kind's recommended size. */
  hd: boolean
  nsfw: boolean
  humor: boolean
  epilepsy: boolean
  artist: string | null
  artistId: string | null
  avatar: string | null
}

export interface SgdbFilters {
  animation: 'static' | 'animated' | 'all'
  style: string | null
  dimension: string | null
  sort: 'liked' | 'newest'
  page: number
}

export interface SgdbStart {
  hasKey: boolean
  steamAppId: number | null
  game: SgdbGame | null
}

/** "Art by … · SteamGridDB" for a kind. */
export interface ArtworkCredit {
  kind: PickerKind
  imageId: number
  artistName: string | null
  originalUrl: string
  /** The kept animated original, when the art moves. */
  animatedPath: string | null
}

export interface ArtworkPreferences {
  /** When animated art moves: always, on hover or focus, or never. */
  animated: 'always' | 'hover' | 'never'
  showNsfw: boolean
  showHumor: boolean
  showEpilepsy: boolean
}

/** The styles and sizes SteamGridDB filters by, per kind (as the backend checks them). */
export const SGDB_STYLES: Record<PickerKind, readonly string[]> = {
  cover: ['alternate', 'blurred', 'white_logo', 'material', 'no_logo'],
  wide: ['alternate', 'blurred', 'white_logo', 'material', 'no_logo'],
  square: ['alternate', 'blurred', 'white_logo', 'material', 'no_logo'],
  hero: ['alternate', 'blurred', 'material'],
  logo: ['official', 'white', 'black', 'custom'],
  icon: ['official', 'custom'],
}
export const SGDB_DIMENSIONS: Record<PickerKind, readonly string[]> = {
  cover: ['600x900', '342x482', '660x930'],
  wide: ['920x430', '460x215'],
  square: ['1024x1024', '512x512'],
  hero: ['1920x620', '3840x1240', '1600x650'],
  logo: [],
  icon: [],
}

export const artPickerIpc = {
  candidates: (gameId: string, kind: PickerKind, term: string | null) =>
    invoke<PickerCandidate[]>('art_picker_candidates', { gameId, kind, term }),
  applyUrl: (gameId: string, kind: PickerKind, url: string) =>
    invoke<void>('art_picker_apply_url', { gameId, kind, url }),
  /** A picture pasted from the clipboard. */
  applyBytes: (gameId: string, kind: PickerKind, bytes: Uint8Array) =>
    invoke<void>('art_picker_apply_bytes', bytes, {
      headers: { 'x-game-id': gameId, 'x-kind': kind },
    }),
  sgdbStart: (gameId: string) => invoke<SgdbStart>('sgdb_start', { gameId }),
  sgdbSearch: (term: string) => invoke<SgdbGame[]>('sgdb_search', { term }),
  /** Checks a key with SteamGridDB, then saves it (a refused key is not saved). */
  sgdbSaveKey: (key: string) =>
    invoke<{ checked: boolean }>('sgdb_save_key', { key }),
  sgdbRemoveKey: () => invoke<void>('sgdb_remove_key'),
  /** Opens SteamGridDB's API key page in the browser. */
  sgdbOpenApiPage: () => invoke<void>('sgdb_open_api_page'),
  sgdbImages: (sgdbGameId: number, kind: PickerKind, filters: SgdbFilters) =>
    invoke<SgdbImage[]>('sgdb_images', { sgdbGameId, kind, filters }),
  sgdbApply: (gameId: string, kind: PickerKind, image: SgdbImage) =>
    invoke<void>('sgdb_apply', {
      gameId,
      kind,
      pick: {
        imageId: image.id,
        url: image.url,
        thumb: image.thumb,
        mime: image.mime,
        animated: image.animated,
        artist: image.artist,
        artistId: image.artistId,
      },
    }),
  credits: (gameId: string) =>
    invoke<ArtworkCredit[]>('artwork_credits', { gameId }),
  variantBytes: (gameId: string, kind: 'wide' | 'square') =>
    invoke<ArrayBuffer>('artwork_variant_bytes', { gameId, kind }),
  variantGames: (kind: 'wide' | 'square') =>
    invoke<string[]>('artwork_variant_games', { kind }),
  animatedBytes: (relativePath: string) =>
    invoke<ArrayBuffer>('artwork_animated_bytes', { relativePath }),
  preferences: () => invoke<ArtworkPreferences>('artwork_preferences'),
  setPreferences: (
    preferences: ArtworkPreferences,
    epilepsyConfirmed: boolean,
  ) =>
    invoke<void>('set_artwork_preferences', {
      preferences,
      epilepsyConfirmed,
    }),
}

/** The picker's error codes in words. */
export function sgdbError(error: unknown): string {
  const code = typeof error === 'string' ? error : ''
  switch (code) {
    case 'sgdb_no_key':
      return 'Add your SteamGridDB API key to browse community artwork.'
    case 'sgdb_bad_key':
      return 'SteamGridDB refused the API key. Check it on steamgriddb.com and paste it again.'
    case 'sgdb_refused':
      return 'SteamGridDB refused this key. Check it on steamgriddb.com and paste it again.'
    case 'sgdb_bad_format':
      return "That doesn't look like a SteamGridDB API key. Copy it again from steamgriddb.com."
    case 'sgdb_rate_limited':
      return 'SteamGridDB asked to slow down. Try again in a minute.'
    case 'sgdb_keychain':
      return 'Windows Credential Manager could not be read.'
    case 'sgdb_bad_search':
      return 'Type a game name to search for.'
    default:
      return code && !code.startsWith('sgdb_')
        ? code
        : 'SteamGridDB could not be reached. Check your connection and try again.'
  }
}
