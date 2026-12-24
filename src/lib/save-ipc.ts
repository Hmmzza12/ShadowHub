import { invoke } from '@tauri-apps/api/core'

export interface SaveProfile {
  id: string
  gameId: string
  gameSourceId: string | null
  name: string
  active: boolean
  autoBackup: boolean
  createdAt: number
}
export interface SaveFilters {
  extensions: string[]
  include: string[]
  exclude: string[]
}
export interface SaveRoot {
  id: string
  profileId: string
  path: string
  kind: string
  origin: string
  confidence: string
  filtersJson: string
}
export interface SaveSnapshot {
  id: string
  profileId: string
  createdAt: number
  reason: string
  parentId: string | null
  totalBytes: number
  changedFiles: number
  pinned: boolean
  state: string
  contentHash: string
}
export interface SaveJob {
  id: string
  profileId: string
  snapshotId: string
  safetyId: string
  createdAt: number
  state: string
  errorCode: string | null
}
export interface SaveSettings {
  autoBackup: boolean
  keepLatest: number
  dailyDays: number
  capBytes: number | null
  /** Size limit per game (Settings redesign): bigger saves are skipped. Null: no limit. */
  gameCapBytes?: number | null
}
/** A game whose last backup was skipped because its saves are over the size limit per game. */
export interface SaveSizeSkip {
  profileId: string
  sizeBytes: number
  limitBytes: number
  skippedAt: number
}
export interface SaveProfileView {
  profile: SaveProfile
  roots: SaveRoot[]
  history: SaveSnapshot[]
  bytes: number
}
export interface SaveView {
  profiles: SaveProfileView[]
  jobs: SaveJob[]
  settings: SaveSettings
  totalBytes: number
  storedBytes?: number | null
  busy: boolean
  gameTitles: Record<string, string>
  sizeSkips?: SaveSizeSkip[]
}
export interface SaveEntry {
  rootId: string
  path: string
  size: number
  hash: string
}
export interface SaveManifest {
  version: number
  id: string
  gameId: string
  profileId: string
  files: SaveEntry[]
  contentHash: string
}
export interface SaveCandidate {
  definitionId: string
  profile: string
  path: string
  available: boolean
  message: string
  filters: SaveFilters
}
// Whole PC at a date (Step 3B): free from this PC's own history.
export type RestoreChange = 'change' | 'same' | 'no_version' | 'running'
export interface RestorePreviewItem {
  profileId: string
  gameId: string
  gameTitle: string
  profileName: string
  currentAt: number | null
  // The save on disk differs from its newest version (unsaved changes).
  liveChanged: boolean
  targetId: string | null
  targetAt: number | null
  change: RestoreChange
}
export interface RestoreBatchItem {
  profileId: string
  gameTitle: string
  profileName: string
  targetId: string
  targetAt: number
  safetyId: string | null
  state: 'pending' | 'restored' | 'rolled_back' | 'failed'
  errorCode: string | null
}
export interface RestoreBatch {
  id: string
  createdAt: number
  targetAt: number
  kind: 'restore' | 'undo'
  undoes: string | null
  state:
    | 'preparing'
    | 'applying'
    | 'completed'
    | 'rolled_back'
    | 'undone'
    | 'interrupted'
    | 'failed'
  errorCode: string | null
  items: RestoreBatchItem[]
  canUndo: boolean
}
/** A save folder a store keeps for a game, waiting for the person's approval. */
export interface SaveSuggestion {
  gameId: string
  gameTitle: string
  profile: string
  path: string
  changedAt: number | null
  later: boolean
}
/** An approved folder that can't be found: whose it is, and whether it is in use. */
export interface MissingFolder {
  rootId: string
  gameId: string
  active: boolean
}
const named = (picks: SaveSuggestion[]) =>
  picks.map(({ gameId, path }) => ({ gameId, path }))
export const saveIpc = {
  view: (gameId: string | null) => invoke<SaveView>('save_view', { gameId }),
  create: (
    gameId: string,
    name: string,
    roots: { path: string; filters: SaveFilters }[],
    gameSourceId: string | null = null,
  ) =>
    invoke<string>('save_profile_create', {
      gameId,
      gameSourceId,
      name,
      roots,
      confirmed: true,
    }),
  configure: (
    profileId: string,
    name: string,
    active: boolean,
    autoBackup: boolean,
    confirmed: boolean,
  ) =>
    invoke<void>('save_profile_configure', {
      profileId,
      name,
      active,
      autoBackup,
      confirmed,
    }),
  settings: (settings: SaveSettings) =>
    invoke<void>('save_settings', { settings }),
  inspect: (profileId: string) =>
    invoke<{ fileCount: number; bytes: number }>('save_inspect', { profileId }),
  backup: (profileId: string) =>
    invoke<{
      snapshotId: string | null
      changedFiles: number
      message: string
    }>('save_backup', { profileId, gameClosed: true }),
  restore: (snapshotId: string) =>
    invoke<string>('save_restore', { snapshotId, confirmed: true }),
  recover: (jobId: string) =>
    invoke<void>('save_recover', { jobId, confirmed: true }),
  manifest: (snapshotId: string) =>
    invoke<SaveManifest>('save_manifest', { snapshotId }),
  verify: (snapshotId: string) => invoke<void>('save_verify', { snapshotId }),
  pin: (snapshotId: string, pinned: boolean) =>
    invoke<void>('save_pin', { snapshotId, pinned }),
  restoreAtPreview: (at: number) =>
    invoke<RestorePreviewItem[]>('save_restore_at_preview', { at }),
  restoreAt: (at: number) =>
    invoke<RestoreBatch>('save_restore_at', { at, confirmed: true }),
  restoreBatches: () => invoke<RestoreBatch[]>('save_restore_batches'),
  /** Opens the profile's save folder in File Explorer: the one named, else the first that is there. */
  openFolder: (profileId: string, rootId: string | null = null) =>
    invoke<void>('save_open_folder', { profileId, rootId }),
  /** The approved folders and files that can't be found on this PC right now. */
  missingFolders: () => invoke<MissingFolder[]>('save_missing_folders'),
  /**
   * Whether a folder that was just chosen can be backed up, and what is in it. Asked before the person approves
   * it; the same check runs again when it is saved. `beside`: the folders it would be backed up together with.
   */
  checkFolder: (
    gameId: string,
    root: { path: string; filters: SaveFilters },
    beside: string[] = [],
  ) =>
    invoke<{ fileCount: number; bytes: number }>('save_check_folder', {
      gameId,
      root,
      beside,
    }),
  undoRestoreBatch: (batchId: string) =>
    invoke<RestoreBatch>('save_restore_batch_undo', {
      batchId,
      confirmed: true,
    }),
  discover: (gameId: string, definition: string | null) =>
    invoke<SaveCandidate[]>('save_discover', { gameId, definition }),
  /** Save folders found for games that have none approved. Only looks. */
  suggestions: () => invoke<SaveSuggestion[]>('save_suggestions'),
  /** Makes a save profile for each of these; nothing is backed up yet. */
  approveSuggestions: (picks: SaveSuggestion[]) =>
    invoke<{
      approved: number
      failed: { gameId: string; path: string; code: string }[]
    }>('save_suggestions_approve', { picks: named(picks), confirmed: true }),
  /** "Not now": remembered, so these aren't suggested again. */
  suggestionsLater: (picks: SaveSuggestion[]) =>
    invoke<void>('save_suggestions_later', { picks: named(picks) }),
}
/** An approved path as Windows shows it: it is stored in the long form, "\\?\C:\…". */
export function plainPath(path: string) {
  return path.replace(/^\\\\\?\\UNC\\/i, '\\\\').replace(/^\\\\\?\\/, '')
}
/** Two spellings of one Windows path. */
export function samePath(a: string, b: string) {
  const plain = (path: string) =>
    plainPath(path.replace(/\//g, '\\')).replace(/\\+$/, '').toLowerCase()
  return plain(a) === plain(b)
}
export { saveError, saveErrorCode } from './save-errors'
