import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { LaunchState } from '@/components/library/game-text'
import { LAUNCH_STATUSES_QUERY_KEY } from '@/features/library/library-data'
import { playIpc, type LibraryItem } from '@/lib/ipc'

export interface LaunchControl {
  id: 'cancel' | 'close' | 'keep' | 'force'
  label: string
  run: () => void
}

/**
 * What can be done with a game that is starting or running, the same on the desktop and in Shadow Mode: Cancel
 * while it starts, Close game while it runs, and, for a game still open ten seconds after it was asked to close,
 * Force close beside Keep playing with what forcing costs. Nothing is ever forced without that press.
 */
export function useLaunchControls(
  game: Pick<LibraryItem, 'title'>,
  launch: LaunchState | null,
  store: string | null,
) {
  const client = useQueryClient()
  const [error, setError] = useState<{ launch: string; text: string } | null>(
    null,
  )
  const [pending, setPending] = useState(false)
  const active =
    launch?.kind === 'starting' || launch?.kind === 'running' ? launch : null
  const run = (action: () => Promise<unknown>) => () => {
    if (pending || !active) return
    setPending(true)
    setError(null)
    action()
      .catch((cause: unknown) =>
        setError({
          launch: active.statusId,
          text:
            typeof cause === 'string'
              ? cause
              : 'The game couldn’t be closed. Close it from inside the game.',
        }),
      )
      .finally(() => {
        setPending(false)
        void client.invalidateQueries({ queryKey: LAUNCH_STATUSES_QUERY_KEY })
      })
  }
  const nothing = {
    controls: [] as LaunchControl[],
    closing: false,
    message: null as string | null,
    warning: false,
    pending,
  }
  if (!active) return nothing
  const id = active.statusId
  const close: LaunchControl = {
    id: 'close',
    label: 'Close game',
    run: run(() => playIpc.close(id)),
  }
  const failed = error?.launch === id ? error.text : null
  switch (active.closing) {
    case 'asked':
      return {
        ...nothing,
        closing: true,
        message:
          failed ??
          `Asked ${game.title} to close. If it asks about saving, answer in the game.`,
      }
    case 'open':
      return {
        ...nothing,
        warning: true,
        message:
          failed ??
          `${game.title} is still open. Force close ends it at once, and progress you haven’t saved in the game is lost.`,
        controls: [
          {
            id: 'keep' as const,
            label: 'Keep playing',
            run: run(() => playIpc.keepOpen(id)),
          },
          {
            id: 'force' as const,
            label: 'Force close',
            run: run(() => playIpc.forceClose(id)),
          },
        ],
      }
    case 'refused':
      return {
        ...nothing,
        controls: [close],
        message:
          failed ??
          `Windows didn’t let SHADOW HUB close ${game.title}. It may run as administrator or be protected by anti-cheat. Close it from inside the game.`,
      }
    default:
      return active.kind === 'starting'
        ? {
            ...nothing,
            controls: [
              {
                id: 'cancel' as const,
                label: 'Cancel',
                run: run(() => playIpc.cancelStart(id)),
              },
            ],
            message:
              failed ?? `${store ?? 'The store'} is opening ${game.title}`,
          }
        : { ...nothing, controls: [close], message: failed }
  }
}
