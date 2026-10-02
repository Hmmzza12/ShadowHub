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
  discover: (gameId: string, definition: string | null) =>
    invoke<SaveCandidate[]>('save_discover', { gameId, definition }),
}
export function saveError(error: unknown): string {
  const code = String(error)
  if (code.includes('cap_reached'))
    return 'Local backup cap reached. Existing versions were kept. Increase the cap in Save Management settings.'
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
