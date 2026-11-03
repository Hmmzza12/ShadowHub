import { createContext, useContext } from 'react'
import { fallbackAppearance, type AppearanceState } from '@/lib/appearance-ipc'
import { setMotionConditions } from '@/features/motion/motion'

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

  // A theme changes colours and corner radius only (D43); layout is chosen separately.
  root.dataset.theme = theme.id
  root.dataset.libraryLayout = appearance.libraryLayout
  root.dataset.reduceMotion = String(appearance.reduceMotion)
  setMotionConditions({ reduceMotion: appearance.reduceMotion })
  root.style.colorScheme = 'dark'

  for (const property of Array.from(root.style)) {
    if (property.startsWith('--sh-')) root.style.removeProperty(property)
  }
  for (const [property, value] of Object.entries(theme.tokens)) {
    root.style.setProperty(property, value)
  }
}
