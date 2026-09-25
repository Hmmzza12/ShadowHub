import { invoke } from '@tauri-apps/api/core'

export type OwnershipState = 'owned' | 'accessible' | 'unknown'
export type InstallationState = 'installed' | 'notInstalled' | 'unknown'

export interface LibrarySource {
  sourceInstanceId: string
  sourceTypeId: string
  sourceLabel: string
  ownership: OwnershipState
}

export interface LibraryInstallation {
  gameSourceId: string
  locationKey: string
  state: InstallationState
}

export interface LibraryItem {
  id: string
  title: string
  sources: LibrarySource[]
  installations: LibraryInstallation[]
}

export interface LibraryPage {
  revision: number
  total: number
  items: LibraryItem[]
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
}

export interface SteamSettingsStatus {
  state: 'unconfigured' | 'configured' | 'unavailable'
  steamId: string | null
  message: string | null
}

export const libraryIpc = {
  page(offset: number, limit: number) {
    return invoke<LibraryPage>('list_library', { offset, limit })
  },
  revision() {
    return invoke<number>('library_revision')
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
