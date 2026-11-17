import { useEffect, useRef } from 'react'
import { useQuery } from '@tanstack/react-query'
import { playIpc } from '@/lib/ipc'
import { defaultUiPreferences } from '@/lib/ui-ipc'
import { windowIpc } from '@/lib/window-ipc'
import { useUiPreferencesQuery } from './ui-preferences'
import { whileBusy } from '@/lib/poll'

/**
 * D39: when a game SHADOW HUB launched is running, the window minimizes if Settings says so for
 * the current mode (desktop: Stay open by default; TV mode: Minimize). Only launches that start
 * running while the app is open count, never ones already running when it starts.
 */
export function useMinimizeOnLaunch(tv: boolean) {
  const preferences = useUiPreferencesQuery().data ?? defaultUiPreferences
  const statuses = useQuery({
    queryKey: ['launch', 'statuses'],
    queryFn: playIpc.statuses,
    refetchInterval: whileBusy(2_000),
    retry: false,
  })
  const seen = useRef<Set<string> | null>(null)
  const minimize = tv
    ? preferences.launchWindowTv === 'minimize'
    : preferences.launchWindowDesktop === 'minimize'
  useEffect(() => {
    if (!statuses.data) return
    const running = statuses.data
      .filter((status) => status.state === 'running')
      .map((status) => status.id)
    if (seen.current === null) {
      seen.current = new Set(running)
      return
    }
    const fresh = running.filter((id) => !seen.current!.has(id))
    for (const id of fresh) seen.current.add(id)
    if (fresh.length && minimize) void windowIpc.minimize().catch(() => {})
  }, [statuses.data, minimize])
}
