import { useQuery } from '@tanstack/react-query'
import { saveIpc } from '@/lib/save-ipc'

/**
 * The save folders that can't be found on this PC right now; asked again every half a minute. One answer for the
 * Saves page, Settings › Save rules and the badge of every game, so they can't say different things.
 */
export function useMissingFolders() {
  return useQuery({
    queryKey: ['saves', 'missing-folders'],
    queryFn: saveIpc.missingFolders,
    refetchInterval: 30_000,
    retry: false,
  }).data
}

/** Whether a folder this game is backed up from can't be found. */
export function useSaveFolderGone(gameId: string) {
  return (
    useMissingFolders()?.some((m) => m.active && m.gameId === gameId) ?? false
  )
}

/** The games whose save folder can't be found, for counts over the whole library. */
export function useGamesWithoutFolder(): ReadonlySet<string> {
  const missing = useMissingFolders()
  return new Set((missing ?? []).filter((m) => m.active).map((m) => m.gameId))
}
