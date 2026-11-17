import { useEffect, useSyncExternalStore } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { authIpc } from '@/lib/auth-ipc'
import { cloudIpc } from '@/lib/cloud-ipc'
import {
  collectionsIpc,
  COLLECTIONS_QUERY_KEY,
  LIBRARY_COUNTS_QUERY_KEY,
} from '@/lib/collections-ipc'
import { libraryIpc, playIpc } from '@/lib/ipc'
import { metadataIpc } from '@/lib/metadata-ipc'
import { whileBusy } from '@/lib/poll'

/** Sidebar counts and collections follow the library revision, like the library page. */
export function useLibraryCounts() {
  const queryClient = useQueryClient()
  const revision = useQuery({
    queryKey: ['library', 'revision'],
    queryFn: libraryIpc.revision,
    refetchInterval: whileBusy(2_000),
    retry: false,
  })
  useEffect(() => {
    if (revision.data === undefined) return
    void queryClient.invalidateQueries({ queryKey: LIBRARY_COUNTS_QUERY_KEY })
    void queryClient.invalidateQueries({ queryKey: COLLECTIONS_QUERY_KEY })
  }, [queryClient, revision.data])
  return useQuery({
    queryKey: LIBRARY_COUNTS_QUERY_KEY,
    queryFn: libraryIpc.counts,
    retry: false,
  })
}

export function useCollections() {
  return useQuery({
    queryKey: COLLECTIONS_QUERY_KEY,
    queryFn: collectionsIpc.list,
    retry: false,
  })
}

/** Store rows the sidebar marks "Couldn't read" (their last known games stay). */
export function useFailingSources() {
  const statuses = useQuery({
    queryKey: ['sources', 'scan-statuses'],
    queryFn: libraryIpc.sourceStatuses,
    refetchInterval: whileBusy(5_000),
    retry: false,
  })
  return new Set(
    (statuses.data ?? [])
      .filter((status) => status.state === 'failed')
      .map((status) => status.sourceInstanceId),
  )
}

/** The game SHADOW HUB launched and is tracking right now, if any. */
export function useRunningGame() {
  const statuses = useQuery({
    queryKey: ['launch', 'statuses'],
    queryFn: playIpc.statuses,
    refetchInterval: whileBusy(5_000),
    retry: false,
  })
  const running = statuses.data?.find((status) => status.state === 'running')
  const details = useQuery({
    queryKey: ['metadata', 'details', running?.gameId],
    queryFn: () => metadataIpc.details(running!.gameId),
    enabled: running !== undefined,
    retry: false,
    staleTime: 60_000,
  })
  if (!running) return null
  return {
    gameId: running.gameId,
    title: details.data?.title ?? null,
    startedAt: running.startedAt ?? null,
  }
}

function subscribeOnline(listener: () => void) {
  window.addEventListener('online', listener)
  window.addEventListener('offline', listener)
  return () => {
    window.removeEventListener('online', listener)
    window.removeEventListener('offline', listener)
  }
}

export function useOnline() {
  return useSyncExternalStore(
    subscribeOnline,
    () => navigator.onLine,
    () => true,
  )
}

export type ProfileState =
  | { kind: 'local' }
  | { kind: 'free'; name: string }
  | { kind: 'cloud' | 'plus'; name: string; lastSync: number | null }
  | { kind: 'offline'; name: string }

const SIGNED_IN = ['signed_in', 'signed_in_cached', 'recovery_ready']

/**
 * The profile card (Batch C). Signed out is a complete state. The plan comes from the Cloud
 * status, read at most every 10 minutes and only while signed in with a Cloud account.
 */
export function useProfileState(): ProfileState {
  const online = useOnline()
  const auth = useQuery({
    queryKey: ['auth', 'state'],
    queryFn: authIpc.state,
    retry: false,
    staleTime: 30_000,
  })
  const signedIn = SIGNED_IN.includes(auth.data?.status ?? '')
  const view = useQuery({
    queryKey: ['cloud', 'view'],
    queryFn: cloudIpc.view,
    enabled: signedIn,
    retry: false,
    staleTime: 30_000,
  })
  const hasAccount = Boolean(view.data?.account)
  const status = useQuery({
    queryKey: ['cloud', 'status', 'profile'],
    queryFn: cloudIpc.status,
    enabled: signedIn && hasAccount && online,
    retry: false,
    staleTime: 600_000,
  })
  if (!signedIn) return { kind: 'local' }
  const name = (auth.data?.email ?? '').split('@')[0] || 'Signed in'
  if (!online) return { kind: 'offline', name }
  const level = status.data?.level ?? status.data?.tier
  const active = status.data?.access_state !== 'inactive'
  if (!hasAccount || !level || level === 'free_account' || !active)
    return { kind: 'free', name }
  const lastSync = Math.max(
    0,
    ...(view.data?.bindings ?? []).map((binding) => binding.lastSync ?? 0),
  )
  return {
    kind: level === 'plus' ? 'plus' : 'cloud',
    name,
    lastSync: lastSync || null,
  }
}

/** "2 min ago", "3 h ago", "yesterday". */
export function ago(timestamp: number, now = Date.now()) {
  const minutes = Math.max(0, Math.round((now - timestamp) / 60_000))
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours} h ago`
  const days = Math.round(hours / 24)
  return days === 1 ? 'yesterday' : `${days} days ago`
}
