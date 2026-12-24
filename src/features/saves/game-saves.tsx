import { useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Button } from '@/components/feedback/button'
import { EmptyCard } from '@/components/feedback/empty-card'
import { SetSaveLocation } from '@/features/details/details-cards'
import { formatBytes, useSaveSummary } from '@/features/details/details-data'
import { toasts } from '@/features/feedback/toast-queue'
import {
  FirstSaveFolder,
  InterruptedRestores,
  SaveRuleBody,
} from '@/features/settings/save-rule-body'
import { useFolderState } from '@/features/settings/save-rule-folders'
import {
  SaveActionDialog,
  type SaveAction,
} from '@/features/settings/save-rule-profile'
import { ago } from '@/features/shell/shell-data'
import type { LibraryItem } from '@/lib/ipc'
import { saveError, saveIpc } from '@/lib/save-ipc'
import { useMissingFolders, useSaveFolderGone } from './missing-folders'
import { gameSavesStates, type GameSavesState } from './saves-overview'
import './game-saves.css'

/** The top card's words: "Protected" only when that is true now, as in the sidebar and Shadow Mode. */
const STATUS: Record<GameSavesState, { dot: string; text: string }> = {
  safe: { dot: 'saves', text: 'Protected' },
  gone: { dot: 'problems', text: 'Save folder missing' },
  unfinished: { dot: 'problems', text: 'Restore not finished' },
  skipped: {
    dot: 'problems',
    text: 'Last backup skipped: over the size limit',
  },
  waiting: { dot: 'off', text: 'Not backed up yet' },
  off: { dot: 'off', text: 'Not backed up any more' },
}

const REASONS: Record<string, string> = {
  manual: 'Backed up by you',
  post_session: 'After a play session',
  pre_restore: 'Safety copy before a restore',
  external: 'A change from outside',
}

/**
 * A game's Saves tab: the Protected card on top (status, how many copies, the last backup, Back up now
 * and Restore…), the copies as a timeline (board 33, 42), and its folders in the same form as an opened game in
 * Settings › Save rules. With no save folder yet there is only a centred card with the ways to set one.
 */
export function GameSaves({ game }: { game: LibraryItem }) {
  const gameId = game.id
  const gameTitle = game.title
  const saves = useSaveSummary(gameId)
  // The same answer as the summary's, asked again while the tab is open: a backup may be running.
  const view = useQuery({
    queryKey: ['saves', 'view', gameId],
    queryFn: () => saveIpc.view(gameId),
    retry: false,
    refetchInterval: 5000,
  })
  const missing = useMissingFolders()
  const folders = useFolderState(gameId, saves.profiles, missing)
  const gone = useSaveFolderGone(gameId)
  const client = useQueryClient()
  const [action, setAction] = useState<SaveAction | null>(null)
  const [restores, setRestores] = useState(0)
  const foldersRef = useRef<HTMLDivElement>(null)
  const backup = useMutation({
    mutationFn: () => saveIpc.backup(saves.activeProfile!.id),
    onSuccess: (result) => {
      void client.invalidateQueries({ queryKey: ['saves'] })
      void client.invalidateQueries({ queryKey: ['library'] })
      toasts.done({
        title: result.snapshotId ? 'Saves backed up' : 'Saves unchanged',
        detail: gameTitle,
      })
    },
  })
  const showCopies = () => {
    setRestores((n) => n + 1)
    requestAnimationFrame(() => {
      foldersRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' })
      // The newest copy's own Restore…, so the keyboard carries on where the eye is.
      const first = foldersRef.current?.querySelector<HTMLElement>(
        '.sh-srule__copy button',
      )
      ;(first ?? foldersRef.current)?.focus({ preventScroll: true })
    })
  }
  if (saves.isPending)
    return (
      <section className="sh-saves-tab" aria-busy="true" aria-label="Saves" />
    )

  const copies = saves.profiles
    .flatMap((view) => view.history)
    .filter((snapshot) => snapshot.state === 'available')
    .sort((a, b) => b.createdAt - a.createdAt)
  const status =
    STATUS[
      (view.data &&
        gameSavesStates(view.data, new Set(gone ? [gameId] : [])).get(
          gameId,
        )) ??
        'waiting'
    ]
  if (view.isError && !view.data)
    return (
      <section className="sh-saves-tab" aria-label="Saves">
        <p className="sh-set-error" role="alert">
          {saveError(view.error)}
        </p>
      </section>
    )

  return (
    <section className="sh-saves-tab" aria-label="Saves">
      <InterruptedRestores view={view.data} act={setAction} />
      {!saves.profiles.length ? (
        <FirstSaveFolder
          game={game}
          card={({ look, looking, advanced }) => (
            <EmptyCard
              title="No save location yet"
              text={`Say where ${gameTitle} keeps its saves and they are backed up here. For a Steam game, SHADOW HUB can look in Steam’s save folder.`}
            >
              <Button
                variant="primary"
                busy={looking}
                busyLabel="Looking…"
                onClick={look}
              >
                Look in Steam’s save folder
              </Button>
              <SetSaveLocation game={game} />
              {advanced}
            </EmptyCard>
          )}
        />
      ) : (
        <>
          <div className="sh-protected" role="group" aria-label={status.text}>
            <div className="sh-protected__head">
              <span
                className={`sh-status-dot sh-status-dot--${status.dot}`}
                aria-hidden="true"
              />
              <strong>{status.text}</strong>
            </div>
            <p className="sh-protected__facts">
              {copies.length} {copies.length === 1 ? 'copy' : 'copies'} ·{' '}
              {saves.lastBackupAt === null
                ? 'no backup yet'
                : `last backup ${ago(saves.lastBackupAt)}`}{' '}
              · {formatBytes(saves.bytes)}
            </p>
            <div className="sh-protected__actions">
              <Button
                variant="primary"
                busy={backup.isPending}
                busyLabel="Backing up…"
                disabled={!saves.activeProfile}
                onClick={() => backup.mutate()}
              >
                Back up now
              </Button>
              <Button variant="secondary" onClick={showCopies}>
                Restore…
              </Button>
            </div>
            {backup.isError ? (
              <p className="sh-card__text sh-card__warn" role="alert">
                {saveError(backup.error)}
              </p>
            ) : null}
          </div>
          {copies.length ? (
            <ol className="sh-copies" aria-label="Copies">
              {copies.slice(0, 12).map((copy, index) => (
                <li key={copy.id} className="sh-copies__item">
                  <span className="sh-copies__dot" aria-hidden="true" />
                  <span className="sh-copies__when">
                    {new Date(copy.createdAt).toLocaleString()}
                    {index === 0 ? <b> · Latest</b> : null}
                  </span>
                  <span className="sh-copies__what">
                    {REASONS[copy.reason] ?? copy.reason}
                  </span>
                  <span className="sh-copies__size">
                    {formatBytes(copy.totalBytes)}
                  </span>
                </li>
              ))}
            </ol>
          ) : null}
          <div
            className="sh-srule__page"
            role="group"
            aria-label="Save folders"
            tabIndex={-1}
            ref={foldersRef}
          >
            <SaveRuleBody
              // Restore… opens the copies, also when they were closed again.
              key={restores}
              game={game}
              profiles={saves.profiles}
              folders={folders.state}
              busy={!!view.data?.busy}
              act={setAction}
              start={restores ? 'copies' : 'closed'}
            />
          </div>
        </>
      )}
      {action ? (
        <SaveActionDialog
          // Another question starts unanswered.
          key={action.kind}
          action={action}
          onAct={setAction}
          onClose={() => setAction(null)}
        />
      ) : null}
    </section>
  )
}
