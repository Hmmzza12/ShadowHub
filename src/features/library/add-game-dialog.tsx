import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Button } from '@/components/feedback/button'
import { ModalDialog } from '@/components/feedback/modal-dialog'
import { toasts } from '@/features/feedback/toast-queue'
import { LIBRARY_COUNTS_QUERY_KEY } from '@/lib/collections-ipc'
import { libraryIpc } from '@/lib/ipc'
import { manualIpc } from '@/lib/manual-ipc'
import { librarySelection } from './selection'

const fileName = (path: string) => path.split(/[\\/]/).pop() ?? path

/** "Add a game manually": a name, the program (Windows' Open dialog) and an optional cover. */
export function AddGameDialog({ onDone }: { onDone: () => void }) {
  const queryClient = useQueryClient()
  const [title, setTitle] = useState('')
  const [program, setProgram] = useState<string | null>(null)
  const [cover, setCover] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const pickProgram = async () => {
    const path = await manualIpc.pickProgram().catch(() => null)
    if (!path) return
    setProgram(path)
    setError(null)
    // A sensible starting name: the program's file name without ".exe".
    if (!title.trim()) setTitle(fileName(path).replace(/\.exe$/i, ''))
  }
  const [coverError, setCoverError] = useState<string | null>(null)
  const pickCover = async () => {
    try {
      const path = await manualIpc.pickCover()
      if (!path) return
      setCover(path)
      setCoverError(null)
    } catch (cause) {
      // The picked image was refused (for example over 20 MB): say why, and keep what was there.
      setCoverError(
        typeof cause === 'string' ? cause : 'This image could not be opened.',
      )
    }
  }
  const add = useMutation({
    mutationFn: () => manualIpc.add(title, program ?? '', cover),
    onSuccess: async (gameId) => {
      await queryClient.invalidateQueries({ queryKey: ['library'] })
      void queryClient.invalidateQueries({ queryKey: LIBRARY_COUNTS_QUERY_KEY })
      // A game added again after Remove from library comes back shown: details read before
      // (still "hidden") must not be reused for up to a minute.
      void queryClient.invalidateQueries({ queryKey: ['metadata'] })
      // Show the new game in the details pane.
      const added = await libraryIpc
        .page(0, 1, `game:${gameId}`, '')
        .catch(() => null)
      if (added?.items[0]) librarySelection.select(added.items[0])
      toasts.done({ title: 'Game added', detail: title.trim() })
      onDone()
    },
    onError: (cause) =>
      setError(
        typeof cause === 'string' ? cause : 'The game could not be added.',
      ),
  })
  const submit = () => {
    if (!title.trim()) return setError('Give the game a name.')
    if (!program) return setError('Choose the game’s program.')
    add.mutate()
  }
  return (
    <ModalDialog
      open
      title="Add a game manually"
      description="Any game on this PC: its name, the program that starts it, and a cover if you like."
      onCancel={onDone}
      actions={
        <>
          <Button variant="ghost" data-safe-choice onClick={onDone}>
            Cancel
          </Button>
          <Button
            variant="primary"
            busy={add.isPending}
            busyLabel="Adding…"
            onClick={submit}
          >
            Add game
          </Button>
        </>
      }
    >
      <form
        className="sh-add-game"
        onSubmit={(event) => {
          event.preventDefault()
          submit()
        }}
      >
        <div className="sh-field">
          <label htmlFor="sh-add-game-name">Name</label>
          <input
            id="sh-add-game-name"
            className="sh-input"
            maxLength={512}
            value={title}
            onChange={(event) => {
              setTitle(event.currentTarget.value)
              setError(null)
            }}
          />
        </div>
        <div className="sh-field">
          <span className="sh-add-game__label" id="sh-add-game-program">
            Program
          </span>
          <div className="sh-add-game__pick">
            <span
              className="sh-add-game__path"
              aria-labelledby="sh-add-game-program"
              title={program ?? undefined}
            >
              {program ? fileName(program) : 'No program chosen'}
            </span>
            <Button variant="secondary" onClick={() => void pickProgram()}>
              Browse…
            </Button>
          </div>
        </div>
        <div className="sh-field">
          <span className="sh-add-game__label" id="sh-add-game-cover">
            Cover (optional)
          </span>
          <div className="sh-add-game__pick">
            <span
              className="sh-add-game__path"
              aria-labelledby="sh-add-game-cover"
              title={cover ?? undefined}
            >
              {cover ? fileName(cover) : 'No image chosen'}
            </span>
            {cover ? (
              <Button
                variant="ghost"
                onClick={() => {
                  setCover(null)
                  setCoverError(null)
                }}
              >
                Remove
              </Button>
            ) : null}
            <Button
              variant="secondary"
              aria-describedby={
                coverError ? 'sh-add-game-cover-error' : undefined
              }
              onClick={() => void pickCover()}
            >
              Browse…
            </Button>
          </div>
          {coverError ? (
            <p
              id="sh-add-game-cover-error"
              className="sh-field__message sh-field__message--error"
              role="alert"
            >
              <span aria-hidden="true">●</span> {coverError}
            </p>
          ) : null}
        </div>
        {error ? (
          <p
            className="sh-field__message sh-field__message--error"
            role="alert"
          >
            <span aria-hidden="true">●</span> {error}
          </p>
        ) : null}
      </form>
    </ModalDialog>
  )
}
