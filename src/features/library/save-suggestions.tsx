import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Button } from '@/components/feedback/button'
import { ModalDialog } from '@/components/feedback/modal-dialog'
import { Icon } from '@/components/icons'
import { toasts } from '@/features/feedback/toast-queue'
import { ago } from '@/features/shell/shell-data'
import {
  plainPath,
  saveError,
  saveIpc,
  type SaveSuggestion,
} from '@/lib/save-ipc'
import {
  SAVE_SUGGESTIONS_KEY,
  useSaveSuggestions,
} from './save-suggestions-data'
import './save-suggestions.css'

const folders = (count: number) =>
  `${count.toLocaleString()} save ${count === 1 ? 'folder' : 'folders'}`

/** The quiet line above the library after a scan: one for all games, with the list behind "Review". */
export function SaveSuggestions({ shown }: { shown: boolean }) {
  const client = useQueryClient()
  const { waiting } = useSaveSuggestions()
  const [open, setOpen] = useState(false)
  const later = useMutation({
    mutationFn: () => saveIpc.suggestionsLater(waiting),
    onSuccess: () =>
      toasts.done({
        title: 'OK, not now',
        detail: 'You find these folders in Settings › Saves & backups.',
      }),
    onSettled: () =>
      client.invalidateQueries({ queryKey: SAVE_SUGGESTIONS_KEY }),
  })
  const games = new Set(waiting.map((s) => s.gameId)).size
  return (
    <>
      {shown && waiting.length ? (
        <div className="sh-savehint" role="status">
          <Icon name="folder" />
          <span className="sh-savehint__text">
            <b>
              Save folders found for {games.toLocaleString()}{' '}
              {games === 1 ? 'game' : 'games'}.
            </b>{' '}
            {later.isError
              ? saveError(later.error)
              : 'Nothing is backed up until you approve it.'}
          </span>
          <span className="sh-savehint__actions">
            <Button
              variant="ghost"
              busy={later.isPending}
              busyLabel="Saving…"
              onClick={() => later.mutate()}
            >
              Not now
            </Button>
            <Button variant="secondary" onClick={() => setOpen(true)}>
              Review
            </Button>
          </span>
        </div>
      ) : null}
      <SaveSuggestionsDialog open={open} onClose={() => setOpen(false)} />
    </>
  )
}

/** The list: each folder approved or put off by itself, or all of them with one confirmation. */
export function SaveSuggestionsDialog({
  open,
  withLater = false,
  onClose,
}: {
  open: boolean
  /** Also lists the ones "Not now" was said to (Settings). */
  withLater?: boolean
  onClose: () => void
}) {
  const client = useQueryClient()
  const { waiting, later } = useSaveSuggestions()
  const [asking, setAsking] = useState(false)
  const refresh = () =>
    Promise.all(
      [SAVE_SUGGESTIONS_KEY, ['saves'], ['library']].map((queryKey) =>
        client.invalidateQueries({ queryKey }),
      ),
    )
  const approve = useMutation({
    mutationFn: (picks: SaveSuggestion[]) => saveIpc.approveSuggestions(picks),
    onSuccess: () => setAsking(false),
    onSettled: refresh,
  })
  const putOff = useMutation({
    mutationFn: (picks: SaveSuggestion[]) => saveIpc.suggestionsLater(picks),
    onSettled: refresh,
  })
  const busy = approve.isPending || putOff.isPending
  const close = () => {
    setAsking(false)
    approve.reset()
    putOff.reset()
    onClose()
  }
  const listed = withLater ? [...waiting, ...later] : waiting
  const failed = approve.data?.failed ?? []
  const problems = approve.isError
    ? [saveError(approve.error)]
    : putOff.isError
      ? [saveError(putOff.error)]
      : [...new Set(failed.map((f) => saveError(f.code)))]
  const done = approve.data?.approved ?? 0
  const status = (
    <>
      {done && !busy ? (
        <p role="status">
          {folders(done)} approved. {done === 1 ? 'It is' : 'They are'} backed
          up after you play.
        </p>
      ) : null}
      {problems.length ? (
        <p className="sh-set-error" role="alert">
          {failed.length ? `${folders(failed.length)} not approved. ` : null}
          {problems.join(' ')}
        </p>
      ) : null}
    </>
  )

  return (
    <>
      <ModalDialog
        open={open}
        layout="wide"
        title="Save folders found"
        description={
          listed.length
            ? 'Approve a folder and SHADOW HUB backs it up on this PC after you play. Nothing is backed up before that.'
            : 'There is nothing left to review.'
        }
        onCancel={close}
        actions={
          <>
            <Button variant="ghost" data-safe-choice onClick={close}>
              Close
            </Button>
            {waiting.length > 1 ? (
              <Button
                variant="primary"
                disabled={busy}
                onClick={() => {
                  approve.reset()
                  setAsking(true)
                }}
              >
                {`Approve all ${waiting.length.toLocaleString()}…`}
              </Button>
            ) : null}
          </>
        }
      >
        {status}
        {listed.length ? (
          <ul className="sh-savelist" aria-label="Save folders found">
            {listed.map((s) => (
              <li key={s.path} className="sh-savelist__item">
                <div className="sh-savelist__text">
                  <p className="sh-savelist__game" title={s.gameTitle}>
                    {s.gameTitle}
                  </p>
                  <p className="sh-savelist__path" title={plainPath(s.path)}>
                    {plainPath(s.path)}
                  </p>
                  <p>
                    {[
                      s.profile,
                      s.changedAt ? `last changed ${ago(s.changedAt)}` : null,
                      s.later ? 'you said Not now' : null,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                </div>
                <span className="sh-savelist__actions">
                  {s.later ? null : (
                    <Button
                      variant="ghost"
                      disabled={busy}
                      aria-label={`Not now: ${s.gameTitle}, ${s.profile}`}
                      onClick={() => putOff.mutate([s])}
                    >
                      Not now
                    </Button>
                  )}
                  <Button
                    variant="secondary"
                    disabled={busy}
                    aria-label={`Approve: ${s.gameTitle}, ${s.profile}`}
                    onClick={() => approve.mutate([s])}
                  >
                    Approve
                  </Button>
                </span>
              </li>
            ))}
          </ul>
        ) : null}
      </ModalDialog>
      <ModalDialog
        open={open && asking && waiting.length > 0}
        title={`Approve all ${folders(waiting.length)}?`}
        description="SHADOW HUB may then copy the files in these folders to its backups on this PC, each time you finish playing. Nothing is copied now, and you can turn any game off later in its Saves card."
        onCancel={() => !busy && setAsking(false)}
        actions={
          <>
            <Button
              variant="ghost"
              data-safe-choice
              disabled={busy}
              onClick={() => setAsking(false)}
            >
              Back
            </Button>
            <Button
              variant="primary"
              busy={approve.isPending}
              busyLabel="Approving…"
              onClick={() => approve.mutate(waiting)}
            >
              Approve all
            </Button>
          </>
        }
      >
        {approve.isError ? status : null}
      </ModalDialog>
    </>
  )
}
