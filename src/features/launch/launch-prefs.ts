import { useQuery } from '@tanstack/react-query'
import { launchIpc } from '@/lib/launch-ipc'

export const LAUNCH_PREFS_KEY = ['launch', 'prefs'] as const

/** The launch animation, its sound and whether the intro was seen. */
export function useLaunchPrefs() {
  return useQuery({
    queryKey: LAUNCH_PREFS_KEY,
    queryFn: launchIpc.get,
    retry: false,
    staleTime: Infinity,
  })
}
