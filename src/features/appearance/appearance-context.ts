import { createContext, useContext } from 'react'
import { fallbackAppearance, type AppearanceState } from '@/lib/appearance-ipc'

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

export function applyAppearance(appearance: AppearanceState) {
  const root = document.documentElement
  const theme =
    appearance.themes.find(
      (candidate) => candidate.id === appearance.resolvedThemeId,
    ) ?? fallbackAppearance.themes[0]!

  root.dataset.theme = theme.id
  root.dataset.themeDensity = theme.layout.density
  root.dataset.themeNavigation = theme.layout.navigation
  root.dataset.themeCards = theme.layout.cards
  root.dataset.libraryLayout = appearance.libraryLayout
  root.dataset.reduceMotion = String(appearance.reduceMotion)
  root.style.colorScheme = theme.id === 'shadow-light' ? 'light' : 'dark'

  for (const property of Array.from(root.style)) {
    if (property.startsWith('--sh-')) root.style.removeProperty(property)
  }
  for (const [property, value] of Object.entries(theme.tokens)) {
    root.style.setProperty(property, value)
  }
}
