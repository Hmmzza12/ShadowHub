import { createContext, useContext } from 'react'
import {
  fallbackAppearance,
  type AppearanceState,
  type ThemeDefinition,
} from '@/lib/appearance-ipc'
import { setMotionConditions } from '@/features/motion/motion'
import type { AuroraPalette } from '@/lib/ui-ipc'

export const APPEARANCE_QUERY_KEY = ['appearance'] as const

export interface AppearanceContextValue {
  appearance: AppearanceState
  isPending: boolean
  isError: boolean
  replace: (appearance: AppearanceState) => void
}

export const AppearanceContext = createContext<AppearanceContextValue | null>(
  null,
)

export function useAppearance() {
  const value = useContext(AppearanceContext)
  if (!value) throw new Error('AppearanceProvider is missing.')
  return value
}

/**
 * D45: Aurora has its own "soft orbit" markup in places (rings, landscape cards, the Continue
 * banner). Without a provider (component tests) it is Obsidian.
 */
export function useIsAurora() {
  return useContext(AppearanceContext)?.appearance.resolvedThemeId === 'aurora'
}

/**
 * D56: Studio is the third launch theme: a track-list library, a player bar, album-style details.
 * Without a provider (component tests) it is Obsidian.
 */
export function useIsStudio() {
  return useContext(AppearanceContext)?.appearance.resolvedThemeId === 'studio'
}

/** D65: Glass is the fourth theme: the game's art, blurred, behind frosted panels. */
export function useIsGlass() {
  return useContext(AppearanceContext)?.appearance.resolvedThemeId === 'glass'
}

export function applyAppearance(
  appearance: AppearanceState,
  palette: AuroraPalette = 'graphite',
) {
  const root = document.documentElement
  const theme =
    appearance.themes.find(
      (candidate) => candidate.id === appearance.resolvedThemeId,
    ) ?? fallbackAppearance.themes[0]!

  // A theme changes colours and corner radius only (D43); layout is chosen separately.
  root.dataset.theme = theme.id
  root.dataset.libraryLayout = appearance.libraryLayout
  root.dataset.reduceMotion = String(appearance.reduceMotion)
  setMotionConditions({ reduceMotion: appearance.reduceMotion })
  // Aurora has two palettes (D61); Silver is a light one. Other themes are dark.
  const silver = theme.id === 'aurora' && palette === 'silver'
  if (theme.id === 'aurora') root.dataset.palette = palette
  else delete root.dataset.palette
  root.style.colorScheme = silver ? 'light' : 'dark'

  for (const property of Array.from(root.style)) {
    if (property.startsWith('--sh-')) root.style.removeProperty(property)
  }
  for (const [property, value] of Object.entries(theme.tokens)) {
    root.style.setProperty(property, value)
  }
  // Custom themes get the Batch B tokens worked out from their own colours, the same way the
  // built-in values were mixed; colours a theme does not set fall back to Obsidian's (:root).
  if (!theme.builtin) {
    for (const [property, value] of Object.entries(DERIVED_TOKENS)) {
      if (!(property in theme.tokens)) root.style.setProperty(property, value)
    }
  }
}

export const DERIVED_TOKENS: Record<string, string> = {
  '--sh-on-problems': 'var(--sh-background)',
  '--sh-warning-surface':
    'color-mix(in srgb, var(--sh-warning) 10%, var(--sh-background))',
  '--sh-warning-border':
    'color-mix(in srgb, var(--sh-warning) 35%, var(--sh-background))',
  '--sh-problems-surface':
    'color-mix(in srgb, var(--sh-problems) 10%, var(--sh-background))',
  '--sh-problems-border':
    'color-mix(in srgb, var(--sh-problems) 40%, var(--sh-background))',
  '--sh-radius-dialog': 'calc(var(--sh-radius-card) + 4px)',
  // Cover art corners: two thirds of the card radius (8 px on Obsidian, 12 px on Aurora).
  '--sh-radius-tile': 'calc(var(--sh-radius-card) * 2 / 3)',
}

/** Themes in the order Settings shows them: Obsidian, Aurora, then custom themes by name. */
export function orderedThemes(themes: ThemeDefinition[]): ThemeDefinition[] {
  const rank = (theme: ThemeDefinition) =>
    theme.id === 'obsidian'
      ? 0
      : theme.id === 'aurora'
        ? 1
        : theme.id === 'studio'
          ? 2
          : theme.id === 'glass'
            ? 3
            : 4
  return [...themes].sort(
    (a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name),
  )
}
