import { invoke } from '@tauri-apps/api/core'

export interface CollectionEntry {
  gameId: string
  favorite: boolean
  status: string | null
  hidden: boolean
  updatedAt: number
}
export interface Artwork {
  id: string
  providerId: string
  kind: string
  sourceUrl: string
  relativePath: string | null
  attribution: string
  selected: boolean
  manual: boolean
}
export interface MetadataField {
  fieldName: string
  valueJson: string | null
  provenanceKind: string
  providerId: string | null
  updatedAt: number
}
export interface GameDetails {
  gameId: string
  title: string
  revision: number
  collection: CollectionEntry | null
  fields: MetadataField[]
  artwork: Artwork[]
  matches: {
    providerId: string
    matchId: string | null
    disabled: boolean
    manual: boolean
  }[]
  refresh: { providerId: string; state: string; errorCode: string | null }[]
  audit: {
    id: string
    fieldName: string
    payloadJson: string
    recordedAt: number
  }[]
}
export interface CatalogueMatch {
  providerMatchId: string
  displayName: string
  releaseDate: number | null
  platforms: string[]
  coverUrl: string | null
}
export interface RefreshProgress {
  running: boolean
  cancelled: boolean
  total: number
  completed: number
  failed: number
  needsMatch: number
  currentProvider: string | null
  errorCode: string | null
}
export const metadataIpc = {
  providers: () => invoke<Array<[string, string]>>('metadata_providers'),
  lookup: () => invoke<void>('open_completion_time_lookup'),
  details: (gameId: string) =>
    invoke<GameDetails>('metadata_details', { gameId }),
  add: (title: string) => invoke<string>('add_collection_game', { title }),
  collection: (entry: CollectionEntry, expectedRevision: number) =>
    invoke<void>('save_collection', { entry, expectedRevision }),
  correct: (
    gameId: string,
    field: string,
    valueJson: string | null,
    expectedRevision: number,
  ) =>
    invoke<void>('correct_metadata', {
      gameId,
      field,
      valueJson,
      expectedRevision,
      confirmed: true,
    }),
  search: (providerId: string, query: string, platform?: string) =>
    invoke<CatalogueMatch[]>('search_metadata', {
      providerId,
      query,
      platform,
    }),
  match: (
    gameId: string,
    providerId: string,
    matchId: string | null,
    expectedRevision: number,
  ) =>
    invoke<void>('choose_metadata_match', {
      gameId,
      providerId,
      matchId,
      expectedRevision,
      confirmed: true,
    }),
  refresh: (gameIds: string[] = []) =>
    invoke<void>('start_metadata_refresh', { gameIds }),
  progress: () => invoke<RefreshProgress>('metadata_refresh_status'),
  cancel: () => invoke<void>('cancel_metadata_refresh'),
  selectArtwork: (id: string) => invoke<void>('choose_artwork', { id }),
  /** Your own image file for one kind (the media editor); checked again in the program. */
  setArtworkFromFile: (gameId: string, kind: string, path: string) =>
    invoke<void>('set_artwork_from_file', { gameId, kind, path }),
  /** Back to automatic: a store's or launcher's image, or the generated tile. */
  resetArtwork: (gameId: string, kind: string) =>
    invoke<'supplied' | 'generated'>('reset_artwork', { gameId, kind }),
  /** Steam art being fetched now: games done of games missing art. */
  artProgress: () =>
    invoke<{ done: number; total: number; paused: boolean }>(
      'artwork_progress',
    ),
  /** The games on screen; their art is fetched first. */
  prioritizeArt: (gameIds: string[]) =>
    invoke<void>('prioritize_artwork', { gameIds }),
  image: (id: string) => invoke<ArrayBuffer>('artwork_bytes', { id }),
  preview: (url: string) => invoke<ArrayBuffer>('artwork_preview', { url }),
  /** The same picture only if it is already on this PC (there is no connection to fetch it over). */
  knownPreview: (url: string) =>
    invoke<ArrayBuffer>('artwork_preview', { url, knownOnly: true }),
  /** The page that wanted these pictures was left: their downloads stop. */
  stopPreviews: (urls: string[]) =>
    invoke<void>('artwork_preview_stop', { urls }),
  /** The connection is back: the program asks the picture servers again at once. */
  connectionBack: () => invoke<void>('artwork_connection_back'),
  settings: () =>
    invoke<{ providerId: string; configured: boolean; unavailable: boolean }[]>(
      'metadata_settings_status',
    ),
  removeSettings: (providerId: string) =>
    invoke<void>('remove_metadata_settings', { providerId }),
}
export function metadataError(error: unknown) {
  return typeof error === 'string'
    ? error
    : 'This operation failed. Your cached collection is unchanged; try again.'
}
