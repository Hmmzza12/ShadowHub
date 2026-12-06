import { type PropsWithChildren, useLayoutEffect } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { appearanceIpc, fallbackAppearance } from '@/lib/appearance-ipc'
import { setHintStyle } from '@/features/controller/hint-style'
import { setMotionConditions } from '@/features/motion/motion'
import { useUiPreferencesQuery } from '@/features/settings/ui-preferences'
import {
  APPEARANCE_QUERY_KEY,
  AppearanceContext,
  applyAppearance,
} from './appearance-context'

export function AppearanceProvider({ children }: PropsWithChildren) {
  const queryClient = useQueryClient()
  const query = useQuery({
    queryKey: APPEARANCE_QUERY_KEY,
    queryFn: appearanceIpc.state,
    retry: false,
  })
  const appearance = query.data ?? fallbackAppearance

  // This PC's own preferences (Settings, 5.7): Reduce motion "Off" and performance mode.
  const ui = useUiPreferencesQuery().data
  const palette = ui?.auroraPalette ?? 'graphite'
  useLayoutEffect(() => {
    applyAppearance(appearance, palette)
  }, [appearance, palette])
  const ignoreSystem = ui?.motionIgnoreSystem ?? false
  const performanceMode = ui?.performanceMode ?? false
  const hintStyle = ui?.hintStyle ?? 'auto'
  useLayoutEffect(() => setHintStyle(hintStyle), [hintStyle])
  useLayoutEffect(() => {
    setMotionConditions({ ignoreSystem, performanceMode })
    document.documentElement.dataset.performance = performanceMode
      ? 'on'
      : 'off'
  }, [ignoreSystem, performanceMode])

  return (
    <AppearanceContext.Provider
      value={{
        appearance,
        isPending: query.isPending,
        isError: query.isError,
        replace: (next) => queryClient.setQueryData(APPEARANCE_QUERY_KEY, next),
      }}
    >
      {children}
    </AppearanceContext.Provider>
  )
}
