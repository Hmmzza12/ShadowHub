import { invoke } from '@tauri-apps/api/core'

export interface EmulatorPreset {
  id: string
  name: string
  platform: string
  argumentTemplate: string
  supportedExtensions: string[]
  documentationUrl: string
  note: string
}

export interface EmulatorProfileInput {
  id: string | null
  name: string
  presetKind: string | null
  platform: string
  executablePath: string
  argumentTemplate: string
  workingDirectory: string | null
  supportedExtensions: string[]
}

export interface EmulatorProfile extends EmulatorProfileInput {
  id: string
  status: 'available' | 'unavailable' | 'invalid'
  statusMessage: string | null
}

export interface RomSourceInput {
  id: string | null
  label: string
  directoryPath: string
  platform: string
  emulatorProfileId: string
  supportedExtensions: string[]
  recursive: boolean
  enabled: boolean
}

export interface RomSource extends RomSourceInput {
  id: string
  status: 'available' | 'unavailable' | 'disabled'
  statusMessage: string | null
}

export interface EmulationGameDetails {
  associationId: string
  groupId: string
  sourceLabel: string
  platform: string
  importedTitle: string
  userTitleOverride: string | null
  defaultProfileId: string
  selectedProfileId: string
  selectedRomFileId: string | null
  files: Array<{
    id: string
    relativePath: string
    discNumber: number | null
    isPlaylist: boolean
    available: boolean
  }>
  compatibleProfiles: EmulatorProfile[]
}

/** An emulator found on this PC (Settings redesign). */
export interface DetectedEmulator {
  presetId: string
  executablePath: string
  /** RetroArch only: the cores in its cores folder, as file names without `_libretro.dll`. */
  cores: string[]
}

/** A game folder an emulator's own settings list (PCSX2.ini, DuckStation's settings.ini, Dolphin.ini). */
export interface RomFolderSuggestion {
  presetId: string
  executablePath: string
  path: string
  /** The system, when the emulator plays only one. */
  systemId: string | null
}

export const emulationIpc = {
  /** Looks in the usual install places and every fixed drive; nothing is saved. */
  detect: () => invoke<DetectedEmulator[]>('emulator_detect'),
  /** Game folders the found emulators list in their own settings. Suggestions only: nothing is saved. */
  romSuggestions: () => invoke<RomFolderSuggestion[]>('rom_folder_suggestions'),
  /** Which known emulator a picked program is; null for one the presets don't know. */
  identify: (path: string) =>
    invoke<DetectedEmulator | null>('emulator_identify', { path }),
  /** Windows' program picker (.exe only); null when cancelled. */
  pickProgram: () => invoke<string | null>('pick_emulator_program'),
  /** "Found N games in this folder": a dry run, nothing is saved. */
  countGames: (
    directory: string,
    extensions: string[],
    recursive: boolean,
    platform?: string,
  ) =>
    invoke<number>('rom_folder_count', {
      directory,
      platform: platform ?? null,
      extensions,
      recursive,
    }),
  presets: () => invoke<EmulatorPreset[]>('emulator_presets'),
  profiles: () => invoke<EmulatorProfile[]>('emulator_profiles'),
  saveProfile: (profile: EmulatorProfileInput) =>
    invoke<EmulatorProfile>('save_emulator_profile', { profile }),
  deleteProfile: (id: string) =>
    invoke<void>('delete_emulator_profile', { id }),
  sources: () => invoke<RomSource[]>('rom_sources'),
  saveSource: (source: RomSourceInput) =>
    invoke<RomSource>('save_rom_source', { source }),
  deleteSource: (id: string) => invoke<void>('delete_rom_source', { id }),
  details: (associationId: string) =>
    invoke<EmulationGameDetails>('emulation_game_details', { associationId }),
  prefer: (associationId: string, profileId: string, romFileId: string) =>
    invoke<void>('set_emulation_launch_preference', {
      associationId,
      profileId,
      romFileId,
    }),
}
