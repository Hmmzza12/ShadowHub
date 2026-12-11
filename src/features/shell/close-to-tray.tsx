import { useEffect } from 'react'
import { useQuery } from '@tanstack/react-query'
import { launchSettingsIpc } from '@/lib/launch-settings-ipc'
import { windowIpc } from '@/lib/window-ipc'
import { useRunningGame } from './shell-data'

/**
 * D97: while a game that has "Close SHADOW HUB to the tray while playing" on is running, the window goes to a tray
 * icon; when the game ends (or the setting is turned off) the window comes back. Draws nothing.
 */
export function CloseToTray() {
  const running = useRunningGame()
  const gameId = running?.gameId ?? null
  const settings = useQuery({
    queryKey: ['launch-settings', gameId],
    queryFn: () => launchSettingsIpc.get(gameId!),
    enabled: gameId !== null,
    retry: false,
  })
  const wanted = gameId !== null && settings.data?.closeToTray === true
  useEffect(() => {
    if (!wanted) return
    void windowIpc.hideToTray().catch(() => undefined)
    return () => {
      void windowIpc.restoreFromTray().catch(() => undefined)
    }
  }, [wanted])
  return null
}
