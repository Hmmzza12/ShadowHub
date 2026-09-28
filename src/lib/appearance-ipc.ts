import { invoke } from '@tauri-apps/api/core'

export type LibraryLayout = 'cover_grid' | 'detailed_list' | 'compact_list'

export interface ThemeLayout {
  density: 'compact' | 'comfortable'
  navigation: 'top' | 'rail'
  cards: 'flat' | 'sharp' | 'framed' | 'soft'
}

export interface ThemeDefinition {
  id: string
  name: string
  version: string
  author: string
  description: string
  compatibilityVersion: number
  builtin: boolean
  tokens: Record<string, string>
  layout: ThemeLayout
}

export interface AppearanceState {
  activeThemeId: string
  resolvedThemeId: string
  fellBack: boolean
  libraryLayout: LibraryLayout
  tileSize: number
  reduceMotion: boolean
  themes: ThemeDefinition[]
  warnings: string[]
}

export interface AppearanceUpdate {
  themeId: string
  libraryLayout: LibraryLayout
  tileSize: number
  reduceMotion: boolean
}

export interface ThemeImportFile {
  path: string
  contentsBase64: string
}

export const builtInThemes: ThemeDefinition[] = [
  {
    id: 'shadow-dark',
    name: 'Shadow Dark',
    version: 'builtin',
    author: 'SHADOW HUB',
    description: 'Dark neutral surfaces with a restrained violet accent.',
    compatibilityVersion: 1,
    builtin: true,
    tokens: {},
    layout: {
      density: 'comfortable',
      navigation: 'top',
      cards: 'soft',
    },
  },
  {
    id: 'shadow-light',
    name: 'Shadow Light',
    version: 'builtin',
    author: 'SHADOW HUB',
    description: 'A high-clarity light workspace for bright environments.',
    compatibilityVersion: 1,
    builtin: true,
    tokens: {},
    layout: {
      density: 'comfortable',
      navigation: 'top',
      cards: 'soft',
    },
  },
  {
    id: 'console-blue',
    name: 'Console Blue',
    version: 'builtin',
    author: 'SHADOW HUB',
    description: 'A framed blue console preset with rail navigation.',
    compatibilityVersion: 1,
    builtin: true,
    tokens: {},
    layout: {
      density: 'comfortable',
      navigation: 'rail',
      cards: 'framed',
    },
  },
  {
    id: 'console-green',
    name: 'Console Green',
    version: 'builtin',
    author: 'SHADOW HUB',
    description: 'A compact green console preset with sharp cards.',
    compatibilityVersion: 1,
    builtin: true,
    tokens: {},
    layout: {
      density: 'compact',
      navigation: 'top',
      cards: 'sharp',
    },
  },
]

export const fallbackAppearance: AppearanceState = {
  activeThemeId: 'shadow-dark',
  resolvedThemeId: 'shadow-dark',
  fellBack: false,
  libraryLayout: 'cover_grid',
  tileSize: 180,
  reduceMotion: false,
  themes: builtInThemes,
  warnings: [],
}

export const appearanceIpc = {
  state: () => invoke<AppearanceState>('appearance_state'),
  update: (update: AppearanceUpdate) =>
    invoke<AppearanceState>('update_appearance', { update }),
  restoreDefaults: () => invoke<AppearanceState>('restore_appearance_defaults'),
  importTheme: (files: ThemeImportFile[]) =>
    invoke<AppearanceState>('import_theme', { files }),
  removeTheme: (themeId: string) =>
    invoke<AppearanceState>('remove_theme', { themeId }),
}
