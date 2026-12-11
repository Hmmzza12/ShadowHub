import { useEffect, useRef } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useRunningGame } from '@/features/shell/shell-data'
import { metadataIpc } from '@/lib/metadata-ipc'
import { progressIpc } from '@/lib/progress-ipc'

/**
 * D99: the first time a game is played it moves to Playing, unless it already has a status that says more (Beaten,
 * Playing) or the person turned this off (Settings › Games & launching). Draws nothing.
 */
export function FirstPlay() {
  const client = useQueryClient()
  const running = useRunningGame()
  const gameId = running?.gameId ?? null
  const on = useQuery({
    queryKey: ['progress', 'first-play'],
    queryFn: progressIpc.firstPlay,
    retry: false,
  })
  const done = useRef<string | null>(null)
  useEffect(() => {
    if (!gameId || on.data !== true || done.current === gameId) return
    done.current = gameId
    void (async () => {
      const details = await metadataIpc.details(gameId)
      const entry = details.collection
      if (entry?.status === 'playing' || entry?.status === 'completed') return
      if ((await progressIpc.get(gameId)).dropped) return
      await metadataIpc.collection(
        {
          gameId,
          favorite: entry?.favorite ?? false,
          hidden: entry?.hidden ?? false,
          status: 'playing',
          updatedAt: entry?.updatedAt ?? 0,
        },
        details.revision,
      )
      void client.invalidateQueries({ queryKey: ['metadata'] })
      void client.invalidateQueries({ queryKey: ['library'] })
    })().catch(() => undefined)
  }, [client, gameId, on.data])
  return null
}
