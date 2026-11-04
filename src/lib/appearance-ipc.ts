import { invoke } from '@tauri-apps/api/core'

export type LibraryLayout = 'cover_grid' | 'detailed_list' | 'compact_list'

export interface ThemeDefinition {
  id: string
  name: string
  version: string
  author: string
  description: string
  compatibilityVersion: number
  builtin: boolean
  tokens: Record<string, string>
}

export interface AppearanceState {
  activeThemeId: string
  resolvedThemeId: string
  fellBack: boolean
  libraryLayout: LibraryLayout
  tileSize: number
  reduceMotion: boolean
  /** Whether the desktop detail pane is open; per PC. */
  detailPaneOpen: boolean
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

/** Launch themes (D43). Their tokens live in src/index.css. */
export const builtInThemes: ThemeDefinition[] = [
  {
    id: 'obsidian',
    name: 'Obsidian',
    version: 'builtin',
    author: 'SHADOW HUB',
    description: 'Near-black with a lime accent. Saves show in ice blue.',
    compatibilityVersion: 1,
    builtin: true,
    tokens: {},
  },
  {
    id: 'aurora',
    name: 'Aurora',
    version: 'builtin',
    author: 'SHADOW HUB',
    description: 'Calm violet with soft corners. Saves show in green.',
    compatibilityVersion: 1,
    builtin: true,
    tokens: {},
  },
]

export const fallbackAppearance: AppearanceState = {
  activeThemeId: 'obsidian',
  resolvedThemeId: 'obsidian',
  fellBack: false,
  libraryLayout: 'cover_grid',
  tileSize: 180,
  reduceMotion: false,
  detailPaneOpen: true,
  themes: builtInThemes,
  warnings: [],
}

export const appearanceIpc = {
  state: () => invoke<AppearanceState>('appearance_state'),
  update: (update: AppearanceUpdate) =>
    invoke<AppearanceState>('update_appearance', { update }),
  restoreDefaults: () => invoke<AppearanceState>('restore_appearance_defaults'),
  setDetailPaneOpen: (open: boolean) =>
    invoke<AppearanceState>('set_detail_pane_open', { open }),
  importTheme: (files: ThemeImportFile[]) =>
    invoke<AppearanceState>('import_theme', { files }),
  removeTheme: (themeId: string) =>
    invoke<AppearanceState>('remove_theme', { themeId }),
}
