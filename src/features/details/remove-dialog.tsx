import { useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { Button } from '@/components/feedback/button'
import { ModalDialog } from '@/components/feedback/modal-dialog'
import { toasts } from '@/features/feedback/toast-queue'
import { librarySelection } from '@/features/library/selection'
import { LIBRARY_COUNTS_QUERY_KEY } from '@/lib/collections-ipc'
import type { LibraryItem } from '@/lib/ipc'
import { manualIpc } from '@/lib/manual-ipc'
import { undoFailed } from './undo-failed'

/** "Remove from library" for a game no store manages: asks first, and the toast has Undo. */
export function RemoveDialog({
  game,
  onClose,
  onError,
}: {
  game: LibraryItem
  onClose: () => void
  onError: (message: string) => void
}) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['metadata'] })
    void queryClient.invalidateQueries({ queryKey: ['library'] })
    void queryClient.invalidateQueries({ queryKey: LIBRARY_COUNTS_QUERY_KEY })
  }
  const remove = async () => {
    const { id, title } = game
    const entries = await manualIpc.remove(id)
    const wasShown = librarySelection.clear(id)
    refresh()
    toasts.done({
      title: 'Removed from library',
      detail: title,
      // This page is gone by the time Undo is pressed, so it uses nothing from it.
      action: {
        label: 'Undo',
        run: () =>
          void manualIpc
            .restore(id, entries)
            .then(() => {
              if (wasShown) librarySelection.select(game)
              toasts.done({ title: 'Back in your library', detail: title })
            })
            .catch((cause: unknown) =>
              undoFailed(
                `undo-remove:${id}`,
                `${title} was not put back.`,
                typeof cause === 'string'
                  ? cause
                  : 'Add it again with + Add. The game’s files are still on this PC.',
              ),
            )
            .finally(refresh),
      },
    })
    void navigate({ to: '/library' })
  }
  return (
    <ModalDialog
      open
      title={`Remove ${game.title} from your library?`}
      description="The game's files stay on this PC. You can add it again with + Add."
      onCancel={onClose}
      actions={
        <>
          <Button variant="ghost" data-safe-choice onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="danger"
            onClick={() => {
              onClose()
              void remove().catch((cause: unknown) =>
                onError(
                  typeof cause === 'string'
                    ? cause
                    : 'The game could not be removed.',
                ),
              )
            }}
          >
            Remove
          </Button>
        </>
      }
    />
  )
}
