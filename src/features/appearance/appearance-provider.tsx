import { type PropsWithChildren, useLayoutEffect } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { appearanceIpc, fallbackAppearance } from '@/lib/appearance-ipc'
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

  useLayoutEffect(() => {
    applyAppearance(appearance)
  }, [appearance])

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
