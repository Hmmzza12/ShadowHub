import { useQuery } from '@tanstack/react-query'
import { ago } from '@/features/shell/shell-data'
import { keyIpc, KEYS_QUERY, type KeyStatus } from '@/lib/key-ipc'

/** The saved keys' states (Steam, SteamGridDB, IGDB): never the keys themselves. */
export function useProviderKeys() {
  const query = useQuery({
    queryKey: KEYS_QUERY,
    queryFn: keyIpc.statuses,
    retry: false,
  })
  return {
    isError: query.isError,
    isPending: query.isPending,
    byId: (id: KeyStatus['providerId']) =>
      query.data?.find((status) => status.providerId === id),
  }
}

/** "Key ending in 4f2a · checked 2 min ago" (or "saved, not checked yet"). */
export function keyLine(status: KeyStatus | undefined) {
  if (!status || status.state !== 'saved') return null
  const ending = status.ending ? `Key ending in ${status.ending}` : 'Key saved'
  return status.checkedAt != null
    ? `${ending} · checked ${ago(status.checkedAt)}`
    : `${ending} · saved, not checked yet`
}
