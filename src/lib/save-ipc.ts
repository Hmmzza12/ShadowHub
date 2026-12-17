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
  /** Opens the profile's save folder in File Explorer. */
  openFolder: (profileId: string) =>
    invoke<void>('save_open_folder', { profileId }),
  undoRestoreBatch: (batchId: string) =>
    invoke<RestoreBatch>('save_restore_batch_undo', {
      batchId,
      confirmed: true,
    }),
  discover: (gameId: string, definition: string | null) =>
    invoke<SaveCandidate[]>('save_discover', { gameId, definition }),
}
export function saveError(error: unknown): string {
  const code = String(error)
  const exact: Record<string, string> = {
    save_restore_nothing_to_change:
      'Nothing to restore: every game is already at that date or has no version from before it.',
    save_restore_batch_safety_failed:
      'A safety copy of the current saves could not be made, so nothing was restored. Check free space and that the games are closed, then try again.',
    save_restore_undo_unavailable:
      'This restore can no longer be undone: its safety copies were removed or it was already undone.',
    save_restore_batch_invalid:
      'The saves changed since the preview. Preview again before restoring.',
    save_game_still_running:
      'A game in this restore is running. Close it, then try again.',
    save_folder_missing:
      'The save folder was not found. It may have moved; choose it again in the game’s Saves.',
    save_folder_open_failed: 'File Explorer could not be opened.',
    save_game_cap_reached:
      'These saves are bigger than the size limit per game, so they weren’t backed up. Raise the limit in Settings › Saves & backups.',
  }
  if (exact[code]) return exact[code]
  if (code.includes('cap_reached'))
    return 'The total limit for all backups is reached. Existing copies were kept. Raise it in Settings › Save rules (Developer options).'
  if (
    code.includes('busy') ||
    code.includes('running') ||
    code.includes('active playtime')
  )
    return 'A game, file writer, or another save operation is active. Close the game and retry after it finishes.'
  if (code.includes('recovery'))
    return 'An interrupted operation requires review. Close the game and use Recover originals below. No automatic external writes were resumed.'
  if (code.includes('corrupt') || code.includes('integrity'))
    return 'This snapshot failed integrity verification. Try an earlier healthy version; current saves were not replaced.'
  if (code.includes('revalid') || code.includes('replaced'))
    return 'The approved location changed or was restored from JSON. Review its exact paths and revalidate the profile.'
  return `Save operation did not complete (${code}). Check the selected scope and permissions before retrying.`
}
