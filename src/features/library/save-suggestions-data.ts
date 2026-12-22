import { useQuery } from '@tanstack/react-query'
import { saveIpc } from '@/lib/save-ipc'

export const SAVE_SUGGESTIONS_KEY = ['save-suggestions'] as const

/** Save folders found for games that have none approved: read when the library opens and after each scan. */
export function useSaveSuggestions() {
  const query = useQuery({
    queryKey: SAVE_SUGGESTIONS_KEY,
    queryFn: saveIpc.suggestions,
    retry: false,
    staleTime: 60_000,
  })
  const all = Array.isArray(query.data) ? query.data : []
  return {
    waiting: all.filter((s) => !s.later),
    later: all.filter((s) => s.later),
  }
}
