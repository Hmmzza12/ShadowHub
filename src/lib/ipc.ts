import { invoke } from '@tauri-apps/api/core'

export type StoreHandoff = 'install' | 'uninstall'

export interface LaunchChoice {
  associationId: string
  label: string
  preferred: boolean
  available: boolean
  message: string
}
export interface LaunchStatus {
  id: string
  gameId: string
  associationId: string
  state: string
  message: string
  candidates: string[]
  sessionId: string | null
  /** Unix ms when the verified session started; set while running. */
  startedAt?: number | null
  /**
   * "Close game" was pressed: "asked"; "open" when it is still there ten seconds later (only then can it be
   * forced); "refused" when Windows did not let SHADOW HUB ask.
   */
  closing?: 'asked' | 'open' | 'refused' | null
}
export interface PlaytimeCorrection {
  id: string
  gameId: string
  deltaMs: number
  reason: string
  createdAt: number
  reversesId: string | null
}
export interface PlaytimeView {
  localMs: number
  correctionsMs: number
  sessions: Array<{
    id: string
    startedAt: number
    endedAt: number | null
    gameSourceId: string | null
    state: string
    endReason: string | null
  }>
  reported: Array<{
    gameSourceId: string
    reportedMs: number
    observedAt: number
    provenance: string
  }>
  corrections: PlaytimeCorrection[]
}
export const playIpc = {
  choices: (gameId: string) =>
    invoke<LaunchChoice[]>('launch_choices', { gameId }),
  /** Which stores can install or uninstall the game in their own client, preferred first. */
  handoffChoices: (gameId: string, action: StoreHandoff) =>
    invoke<LaunchChoice[]>('store_handoff_choices', { gameId, action }),
  /** Opens the store's install or uninstall page; SHADOW HUB never does either itself. */
  handoff: (gameId: string, associationId: string, action: StoreHandoff) =>
    invoke<void>('store_handoff', { gameId, associationId, action }),
  openFolder: (gameId: string) =>
    invoke<void>('open_install_folder', { gameId }),
  /** The folder "Open folder" would show, or null when the game has none that can be shown. */
  folder: (gameId: string) => invoke<string | null>('game_folder', { gameId }),
  /** OB2: installed size (Steam's own figure, else the install folder's); null when unknown. */
  installSize: (gameId: string) =>
    invoke<{ bytes: number; drive: string | null } | null>(
      'game_install_size',
      { gameId },
    ),
  /** OB2: this game's place among the library's played games; null when not played. */
  playtimeRank: (gameId: string) =>
    invoke<{ rank: number; played: number } | null>('game_playtime_rank', {
      gameId,
    }),
  launch: (gameId: string, associationId: string | null) =>
    invoke<LaunchStatus>('launch_game', { gameId, associationId }),
  statuses: () => invoke<LaunchStatus[]>('launch_statuses'),
  cancel: (id: string) => invoke<void>('cancel_launch', { id }),
  /** Cancel while a game is still starting; true when its store may still open it. */
  cancelStart: (id: string) => invoke<boolean>('cancel_game_start', { id }),
  /** Asks a running game to close, as its own ✕ does; it can still ask about saving. */
  close: (id: string) => invoke<LaunchStatus>('close_game', { id }),
  /** "Keep playing": nothing more is asked of the game. */
  keepOpen: (id: string) => invoke<void>('keep_game_open', { id }),
  /** Ends a game that did not close by itself; what is not saved in it is lost. */
  forceClose: (id: string) =>
    invoke<void>('force_close_game', { id, confirmed: true }),
  time: (gameId: string) => invoke<PlaytimeView>('game_playtime', { gameId }),
  correct: (
    gameId: string,
    deltaMs: number,
    reason: string,
    reversesId: string | null,
  ) =>
    invoke<void>('correct_playtime', {
      gameId,
      deltaMs,
      reason,
      reversesId,
      confirmed: true,
    }),
}

export type OwnershipState = 'owned' | 'accessible' | 'unknown'
export type InstallationState = 'installed' | 'notInstalled' | 'unknown'

export interface LibrarySource {
  gameSourceId: string
  externalId: string
  sourceInstanceId: string
  sourceTypeId: string
  sourceLabel: string
  ownership: OwnershipState
}

export interface LibraryInstallation {
  gameSourceId: string
  locationKey: string
  state: InstallationState
  /** The drive it is on isn't connected: it is still installed there. */
  driveAway?: boolean
}

/** Where a game's saves stand: one status line everywhere (SaveStatus). */
export type SaveStatus = 'conflict' | 'cloud' | 'backed_up' | 'local'

export type LibrarySort = 'name' | 'recent' | 'added' | 'playtime' | 'rating'

export interface LibraryItem {
  /** Unix ms of the latest session start. */
  lastPlayedAt?: number | null
  /** Sessions plus corrections, in ms. */
  playedMs?: number
  saveStatus?: SaveStatus
  favorite?: boolean
  collectionStatus?: string | null
  hidden?: boolean
  coverId?: string | null
  /** The background and the logo: a game with no cover gets one built from them (B4). */
  heroId?: string | null
  logoId?: string | null
  achievementTotal?: number
  achievementUnlocked?: number
  /** Where the counts come from: "manual" and "custom" are ticked by the person, never official. */
  achievementSource?: 'official' | 'local' | 'manual' | 'custom' | null
  preferredSourceId?: string | null
  id: string
  title: string
  sources: LibrarySource[]
  installations: LibraryInstallation[]
}

/** Sidebar counts; hidden games are never counted. */
export interface LibraryCounts {
  all: number
  recent: number
  favorites: number
  installed: number
  wanted: number
  backlog: number
  playing: number
  completed: number
  /** Games the user hid (not ones removed from the library). */
  hidden?: number
  /** Games whose page asks which Steam game they are. */
  unmatched?: number
  sources: { sourceInstanceId: string; displayName: string; count: number }[]
  /** Emulator games by system ("playstation-2"); empty systems are left out. */
  systems?: { platform: string; count: number }[]
  /** Emulator games of every system, each counted once. */
  emulators?: number
}

export interface LibraryPage {
  revision: number
  /** Games in this view after the Installed toggle. */
  total: number
  /** Games in this view without the Installed toggle. */
  unfilteredTotal?: number
  /** Installed games in this view. */
  installedTotal?: number
  items: LibraryItem[]
}

export interface LibraryView {
  sort?: LibrarySort
  installedOnly?: boolean
}

export interface SourceScanStatus {
  runId: string
  sourceInstanceId: string
  state:
    | 'queued'
    | 'running'
    | 'completed'
    | 'partial'
    | 'cancelled'
    | 'failed'
    | 'interrupted'
  completeness: 'complete' | 'partial' | 'unavailable' | 'cancelled'
  committedObservations: number
  committedBatches: number
  cancellationRequested: boolean
  errorCode: string | null
  errorMessage: string | null
  /** Unix ms when this store's last completed scan finished. */
  lastCompletedAt?: number | null
}

export interface SteamSettingsStatus {
  state: 'unconfigured' | 'configured' | 'unavailable'
  steamId: string | null
  message: string | null
}

export interface SourceDescriptor {
  sourceInstanceId: string
  sourceTypeId: string
  displayName: string
  availability:
    'available' | 'degraded' | 'requiresConfiguration' | 'unavailable'
  availabilityMessage: string | null
  libraryScan: boolean
  configurationFields: Array<{
    key: string
    label: string
    kind: 'text' | 'secret'
    required: boolean
  }>
}

export interface DiagnosticLogEntry {
  timestamp: string | null
  level: string | null
  event: string | null
  message: string
  sourceInstanceId: string | null
  runId: string | null
}

export interface DiagnosticLogPage {
  entries: DiagnosticLogEntry[]
  nextCursor: string | null
  malformedEntriesSkipped: number
}

export interface SnapshotPreview {
  formatVersion: number
  datasetId: string
  schemaVersion: number
  libraryRevision: number
  sources: number
  games: number
  gameSources: number
  installations: number
  fieldProvenance: number
  playSessions: number
}

/** Settings › System's "What will change" before a library restore. */
export interface SnapshotChanges {
  snapshot: SnapshotPreview
  /** Unix ms when the snapshot was made. */
  exportedAt: number
  gamesAdded: number
  gamesRestored: number
  gamesLeaving: number
  sessionsAdded: number
}

export interface RestoreSchedule {
  restartRequired: boolean
  recoveryBackupCreated: boolean
  adjustedInstallations: number
}

export const libraryIpc = {
  prefer(
    gameId: string,
    associationId: string | null,
    expectedRevision: number,
  ) {
    return invoke<void>('set_preferred_source', {
      gameId,
      associationId,
      expectedRevision,
    })
  },
  split(
    gameId: string,
    associationIds: string[],
    expectedRevision: number,
    confirmed: boolean,
  ) {
    return invoke<string>('split_library_game', {
      gameId,
      associationIds,
      expectedRevision,
      confirmed,
    })
  },
  merge(gameIds: string[], expectedRevision: number, confirmed: boolean) {
    return invoke<string>('merge_library_games', {
      gameIds,
      expectedRevision,
      confirmed,
    })
  },
  page(
    offset: number,
    limit: number,
    filter = 'all',
    search = '',
    view?: LibraryView,
  ) {
    return invoke<LibraryPage>('list_library', {
      offset,
      limit,
      filter,
      search,
      ...view,
    })
  },
  revision() {
    return invoke<number>('library_revision')
  },
  counts() {
    return invoke<LibraryCounts>('library_counts')
  },
  sourceStatuses() {
    return invoke<SourceScanStatus[]>('source_scan_statuses')
  },
}

export const steamSettingsIpc = {
  status() {
    return invoke<SteamSettingsStatus>('steam_settings_status')
  },
  save(steamId: string, apiKey: string) {
    return invoke<SteamSettingsStatus>('save_steam_settings', {
      steamId,
      apiKey,
    })
  },
  remove() {
    return invoke<SteamSettingsStatus>('remove_steam_settings')
  },
}

export const sourceIpc = {
  paths(sourceInstanceId: string) {
    return invoke<string[]>('source_scan_paths', { sourceInstanceId })
  },
  savePaths(sourceInstanceId: string, paths: string[]) {
    return invoke<void>('save_source_scan_paths', { sourceInstanceId, paths })
  },
  descriptors() {
    return invoke<SourceDescriptor[]>('source_descriptors')
  },
  statuses() {
    return invoke<SourceScanStatus[]>('source_scan_statuses')
  },
  start(sourceInstanceId: string) {
    return invoke<SourceScanStatus>('start_source_scan', { sourceInstanceId })
  },
  cancel(runId: string) {
    return invoke<boolean>('cancel_source_scan', { runId })
  },
}

export const diagnosticIpc = {
  page(cursor: string | null, limit: number) {
    return invoke<DiagnosticLogPage>('diagnostic_logs', { cursor, limit })
  },
  /** Shows SHADOW HUB's own log folder in File Explorer. */
  openFolder() {
    return invoke<void>('open_logs_folder')
  },
  /** Builds the diagnostics zip and lists what is in it; nothing is saved yet. */
  prepareExport() {
    return invoke<DiagnosticsExport>('diagnostics_export_prepare')
  },
  /** Windows' Save dialog for the prepared zip; false when cancelled. The page passes no path. */
  saveExport(id: string) {
    return invoke<boolean>('diagnostics_export_save', { id })
  },
}

export interface DiagnosticsExportFile {
  name: string
  bytes: number
  what: string
}

export interface DiagnosticsExport {
  id: string
  files: DiagnosticsExportFile[]
  totalBytes: number
  fileName: string
}

export const recoveryIpc = {
  exportSnapshot() {
    return invoke<string>('export_library_snapshot')
  },
  previewSnapshot(json: string) {
    return invoke<SnapshotPreview>('preview_library_snapshot', { json })
  },
  /** What restoring this snapshot would change in this library; reads only, writes nothing. */
  compareSnapshot(json: string) {
    return invoke<SnapshotChanges>('compare_library_snapshot', { json })
  },
  restoreSnapshot(json: string, confirmed: boolean) {
    return invoke<RestoreSchedule>('restore_library_snapshot', {
      json,
      confirmed,
    })
  },
}

/** Steam's review summary for a Steam game (D30). */
export interface ReviewSummary {
  description: string
  percent: number
  total: number
}
export interface NewsItem {
  gid: string
  title: string
  feedLabel: string
  /** Unix ms. */
  publishedAt: number
  /** The first lines of the post as plain text; empty when it has none. */
  excerpt?: string
}
export interface GameExtras {
  /** False for games that are not on Steam and not matched to it: their cards keep the empty states. */
  steam: boolean
  reviews: ReviewSummary | null
  news: NewsItem[]
}

/** What a store says about a game (B2), in its own words, in the PC's language. */
export interface GameInfo {
  description: string | null
  developers: string[]
  publishers: string[]
  /** As the store writes it ("1 Oct, 2007"). */
  releaseDate: string | null
  genres: string[]
  /** Who says it: "Steam" or "Epic Games". */
  source?: string | null
}

/** Asked only when a game's details open; Steam is never asked while a game runs. */
export const extrasIpc = {
  info: (gameId: string) => invoke<GameInfo | null>('game_info', { gameId }),
  get: (gameId: string) => invoke<GameExtras>('game_extras', { gameId }),
  /** People playing it right now on Steam; null when Steam does not say. */
  players: (gameId: string) =>
    invoke<number | null>('game_players', { gameId }),
  openNews: (gameId: string, gid: string) =>
    invoke<void>('open_steam_news', { gameId, gid }),
}
