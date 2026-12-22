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
  /** How the game was found: its own store ID, its Steam Store match ('store') or its name. */
  matchedBy:
    | 'choice'
    | 'steam'
    | 'egs'
    | 'gog'
    | 'uplay'
    | 'origin'
    | 'bnet'
    | 'store'
    | 'name'
    | null
  addedByHand: boolean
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

/** An official picture from the game's own store (Store tab), for one kind. */
export interface StoreImage {
  kind: PickerKind
  /** "Epic Games Store" or "GOG". */
  store: string
  label: string
  url: string
  width: number
  height: number
}

/** A web image search result (Web tab); the full picture is downloaded only when picked. */
export interface WebImage {
  image: string
  thumb: string
  page: string | null
  domain: string
  title: string
  width: number
  height: number
  provider: 'duckduckgo' | 'google'
}

/** What the Web tab says when a search cannot be made. */
export function webError(error: unknown): string {
  if (error === 'web_bad_query') return 'Type a few words to search for.'
  if (error === 'web_unavailable') return 'Web search is unavailable right now.'
  return typeof error === 'string'
    ? error
    : 'Web search is unavailable right now.'
}

export const artPickerIpc = {
  candidates: (gameId: string, kind: PickerKind, term: string | null) =>
    invoke<PickerCandidate[]>('art_picker_candidates', { gameId, kind, term }),
  applyUrl: (gameId: string, kind: PickerKind, url: string) =>
    invoke<void>('art_picker_apply_url', { gameId, kind, url }),
  /** A picture the picker offers, converted as Apply would keep it for this kind (PNG bytes). */
  preview: (kind: PickerKind, url: string) =>
    invoke<ArrayBuffer>('art_picker_preview', { kind, url }),
  /** The official pictures of the game's own stores, every kind at once (empty: no Store tab). */
  store: (gameId: string) =>
    invoke<StoreImage[]>('art_picker_store', { gameId }),
  /** A web image search (DuckDuckGo, else Google Images; SafeSearch on). */
  webSearch: (query: string) =>
    invoke<WebImage[]>('web_image_search', { query }),
  webThumbnail: (url: string) =>
    invoke<ArrayBuffer>('web_image_thumbnail', { url }),
  webPreview: (kind: PickerKind, url: string) =>
    invoke<ArrayBuffer>('web_image_preview', { kind, url }),
  webApply: (gameId: string, kind: PickerKind, image: WebImage) =>
    invoke<void>('web_image_apply', {
      gameId,
      kind,
      url: image.image,
      page: image.page,
    }),
  webOpenSearch: (query: string) =>
    invoke<void>('web_image_open_search', { query }),
  /** A picture pasted from the clipboard. */
  applyBytes: (gameId: string, kind: PickerKind, bytes: Uint8Array) =>
    invoke<void>('art_picker_apply_bytes', bytes, {
      headers: { 'x-game-id': gameId, 'x-kind': kind },
    }),
  sgdbStart: (gameId: string) => invoke<SgdbStart>('sgdb_start', { gameId }),
  sgdbSearch: (term: string) => invoke<SgdbGame[]>('sgdb_search', { term }),
  /** A game's card in the chooser: its first cover and logo thumbnails on SteamGridDB. */
  sgdbGameArt: (sgdbGameId: number) =>
    invoke<{ cover: string | null; logo: string | null }>('sgdb_game_art', {
      sgdbGameId,
    }),
  /** Saves the SteamGridDB game the person chose for this game. */
  sgdbChooseGame: (gameId: string, sgdbGameId: number) =>
    invoke<void>('sgdb_choose_game', { gameId, sgdbGameId }),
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
  /** The games whose icon is at least `min` pixels both ways, each with that icon's id. */
  largeIcons: (min: number) =>
    invoke<[gameId: string, iconId: string][]>('artwork_large_icons', { min }),
  animatedBytes: (relativePath: string) =>
    invoke<ArrayBuffer>('artwork_animated_bytes', { relativePath }),
  /** The address of the picture in use for a kind (null for a file, a pasted picture or none). */
  inUse: (gameId: string, kind: PickerKind) =>
    invoke<string | null>('artwork_in_use', { gameId, kind }),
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
