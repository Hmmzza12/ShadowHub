import { useQuery } from '@tanstack/react-query'
import {
  samePath,
  saveIpc,
  type MissingFolder,
  type SaveProfileView,
} from '@/lib/save-ipc'
import type { FolderState } from './save-rule-profile'

/** What is known about each folder of a game: is it there, and is it the one Steam uses. */
export function useFolderState(
  gameId: string,
  profiles: SaveProfileView[],
  missing: MissingFolder[] | undefined,
) {
  const roots = profiles.filter((p) => p.profile.active).flatMap((p) => p.roots)
  // The same look in Steam's save folder as "Look in Steam's save folder": a folder it finds too is Steam's.
  const found = useQuery({
    queryKey: ['saves', 'discover', gameId],
    queryFn: () => saveIpc.discover(gameId, null),
    enabled: roots.length > 0,
    staleTime: 5 * 60_000,
    retry: false,
  })
  const state: FolderState = {
    missing: (id) => missing?.some((m) => m.rootId === id) ?? false,
    automatic: (path) =>
      found.data
        ? found.data.some((c) => c.available && samePath(c.path, path))
        : null,
  }
  return {
    state,
    roots,
    known: found.data !== undefined,
    checked: missing !== undefined && !found.isPending,
  }
}
