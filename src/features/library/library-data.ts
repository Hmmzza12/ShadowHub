import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { libraryIpc, playIpc, sourceIpc } from '@/lib/ipc'
import { metadataIpc } from '@/lib/metadata-ipc'
import { whileBusy } from '@/lib/poll'

export const LAUNCH_STATUSES_QUERY_KEY = ['launch', 'statuses'] as const

/** SHADOW HUB's own launches: starting, running and recent failures. */
export function useLaunchStatuses() {
  return useQuery({
    queryKey: LAUNCH_STATUSES_QUERY_KEY,
    queryFn: playIpc.statuses,
    refetchInterval: whileBusy(2_000),
    retry: false,
  })
}

/** The current time, ticking every 30 s while something shows running minutes. */
export function useNow(ticking: boolean) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!ticking) return
    const timer = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(timer)
  }, [ticking])
  return now
}

export function useSourceDescriptors() {
  return useQuery({
    queryKey: ['sources', 'descriptors'],
    queryFn: sourceIpc.descriptors,
    staleTime: 60_000,
    retry: false,
  })
}

/** Scan runs per store: running, queued, failed or done. */
export function useScanStatuses() {
  return useQuery({
    queryKey: ['sources', 'scan-statuses'],
    queryFn: libraryIpc.sourceStatuses,
    refetchInterval: whileBusy(2_000),
    retry: false,
  })
}

/** Tells the artwork worker which games are on screen, so their art comes first. */
export function usePrioritizeArt(gameIds: string[]) {
  const key = gameIds.slice(0, 120).join('|')
  useEffect(() => {
    if (!key) return
    const timer = setTimeout(
      () => void metadataIpc.prioritizeArt(key.split('|')).catch(() => {}),
      400,
    )
    return () => clearTimeout(timer)
  }, [key])
}
