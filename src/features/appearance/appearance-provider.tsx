import { type PropsWithChildren, useLayoutEffect } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { appearanceIpc, fallbackAppearance } from '@/lib/appearance-ipc'
import { setHintStyle } from '@/features/controller/hint-style'
import { setMotionConditions } from '@/features/motion/motion'
import { rememberStartup } from '@/features/motion/startup-store'
import { useUiPreferencesQuery } from '@/features/settings/ui-preferences'
import { defaultUiPreferences } from '@/lib/ui-ipc'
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
  // D70: full motion (Reduce motion: Off) is the default until the saved choice is read.
  const ignoreSystem =
    ui?.motionIgnoreSystem ?? defaultUiPreferences.motionIgnoreSystem
  const performanceMode = ui?.performanceMode ?? false
  const hintStyle = ui?.hintStyle ?? 'auto'
  // D66 (part 4): the start-up logo is decided before the first paint, from what was last stored.
  const startupOn = ui?.startupAnimation
  useLayoutEffect(() => {
    if (startupOn === undefined) return
    rememberStartup({
      on: startupOn,
      performance: performanceMode,
      reduceMotion: appearance.reduceMotion,
      ignoreSystem,
    })
  }, [startupOn, performanceMode, appearance.reduceMotion, ignoreSystem])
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
