import { useRef, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Button } from '@/components/feedback/button'
import { EmptyCard } from '@/components/feedback/empty-card'
import { SetSaveLocation } from '@/features/details/details-cards'
import { formatBytes, useSaveSummary } from '@/features/details/details-data'
import { toasts } from '@/features/feedback/toast-queue'
import { ago } from '@/features/shell/shell-data'
import type { LibraryItem } from '@/lib/ipc'
import { saveError, saveIpc } from '@/lib/save-ipc'
import { SaveManagement } from './save-management'
import './game-saves.css'

const REASONS: Record<string, string> = {
  manual: 'Backed up by you',
  post_session: 'After a play session',
  pre_restore: 'Safety copy before a restore',
  external: 'A change from outside',
}

/**
 * A game's Saves tab: the Protected card on top (status, how many copies, the last backup, Back up now
 * and Restore…), the copies as a timeline (board 33, 42), and, with no save location yet, a centred
 * card with the two ways to set one. The careful parts (approving a folder, restoring with a safety
 * copy) are the existing Save Management flow, opened from here.
 */
export function GameSaves({ game }: { game: LibraryItem }) {
  const gameId = game.id
  const gameTitle = game.title
  const sources = game.sources
  const saves = useSaveSummary(gameId)
  const client = useQueryClient()
  const [tools, setTools] = useState(false)
  const [discover, setDiscover] = useState(0)
  const toolsRef = useRef<HTMLDivElement>(null)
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
  const open = (find: boolean) => {
    setTools(true)
    if (find) setDiscover((n) => n + 1)
    requestAnimationFrame(() =>
      toolsRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' }),
    )
  }
  if (saves.isPending)
    return (
      <section className="sh-saves-tab" aria-busy="true" aria-label="Saves" />
    )

  const copies = saves.profiles
    .flatMap((view) => view.history)
    .filter((snapshot) => snapshot.state === 'available')
    .sort((a, b) => b.createdAt - a.createdAt)
  const none = saves.profiles.length === 0

  return (
    <section className="sh-saves-tab" aria-label="Saves">
      {none ? (
        <EmptyCard
          title="No save location yet"
          text={`Say where ${gameTitle} keeps its saves and they are backed up here. For a Steam game, SHADOW HUB can look in Steam’s save folder.`}
        >
          <Button variant="primary" onClick={() => open(true)}>
            Look in Steam’s save folder
          </Button>
          <SetSaveLocation game={game} />
        </EmptyCard>
      ) : (
        <>
          <div className="sh-protected" role="group" aria-label="Protected">
            <div className="sh-protected__head">
              <span
                className={`sh-status-dot sh-status-dot--${saves.lastBackupAt === null ? 'off' : 'saves'}`}
                aria-hidden="true"
              />
              <strong>
                {saves.lastBackupAt === null
                  ? 'Not backed up yet'
                  : 'Protected'}
              </strong>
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
              <Button variant="secondary" onClick={() => open(false)}>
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
        </>
      )}
      <div ref={toolsRef}>
        <SaveManagement
          gameId={gameId}
          gameTitle={gameTitle}
          sources={sources}
          compact
          addOpen={tools}
          discoverSignal={discover}
        />
      </div>
    </section>
  )
}
