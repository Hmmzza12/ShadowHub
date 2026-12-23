import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useNavigate, useRouterState } from '@tanstack/react-router'
import { Button, UnavailableButton } from '@/components/feedback/button'
import { unlinked } from '@/components/library/game-text'
import { requestCouchMode } from '@/features/couch/navigation'
import { toasts } from '@/features/feedback/toast-queue'
import { removeFromLibraryTv } from '@/features/tv/tv-remove'
import { tvModal } from '@/features/tv/tv-modal-store'
import type { LibraryItem } from '@/lib/ipc'
import { manualIpc } from '@/lib/manual-ipc'
import { RemoveDialog } from './remove-dialog'
import { MISSING_FILE, MISSING_PROGRAM } from './missing-words'

/**
 * A game no store manages whose files are gone from where they were: it is not uninstalled for the person, so
 * nothing is taken away. It can be pointed to its new place, or leave the library.
 */
export function MissingGame({ game }: { game: LibraryItem }) {
  const client = useQueryClient()
  const navigate = useNavigate()
  const tv = useRouterState({
    select: (state) => state.location.pathname.startsWith('/tv'),
  })
  const [removing, setRemoving] = useState(false)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const own = unlinked(game)
  const locate = async () => {
    setNotice(null)
    // Windows' own file window needs a mouse.
    if (tv) {
      if (await tvModal.needsDesktop('Finding a moved game'))
        requestCouchMode(false)
      return
    }
    try {
      const program = await manualIpc.pickProgram()
      if (!program) return
      setBusy(true)
      await manualIpc.locate(game.id, program)
      toasts.done({ title: 'Game found', detail: game.title })
      void client.invalidateQueries({ queryKey: ['library'] })
      void client.invalidateQueries({ queryKey: ['metadata'] })
    } catch (cause) {
      setNotice(
        typeof cause === 'string' ? cause : 'The game could not be changed.',
      )
    } finally {
      setBusy(false)
    }
  }
  const remove = async () => {
    if (!tv) setRemoving(true)
    else if (await removeFromLibraryTv(game, client))
      void navigate({ to: '/tv' })
  }
  return (
    <span className="sh-play-action__install">
      <UnavailableButton
        className="sh-play-action__running"
        reason={own ? MISSING_PROGRAM : MISSING_FILE}
      >
        Not found
      </UnavailableButton>
      {own ? (
        <span className="sh-play-action__choices">
          <Button
            variant="secondary"
            busy={busy}
            busyLabel="Saving…"
            onClick={() => void locate()}
          >
            Locate…
          </Button>
          <Button variant="ghost" onClick={() => void remove()}>
            Remove from library
          </Button>
        </span>
      ) : null}
      {notice ? (
        <span className="sh-why" role="alert">
          {notice}
        </span>
      ) : null}
      {removing ? (
        <RemoveDialog
          game={game}
          onClose={() => setRemoving(false)}
          onError={setNotice}
        />
      ) : null}
    </span>
  )
}
