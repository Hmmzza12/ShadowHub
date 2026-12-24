import { useSaveFolderGone } from '@/features/saves/missing-folders'
import type { LibraryItem, SaveStatus as Status } from '@/lib/ipc'
import { cn } from '@/lib/utils'
import { saveStatusWords } from './game-text'
import './library.css'

/**
 * A game's save status line, everywhere it shows: tiles, list rows, the game's own page and Shadow Mode. When its
 * save folder can't be found it says so, as the Saves page does: "Backed up" would hide that nothing new is.
 */
export function GameSaveStatus({
  game,
  store,
  className,
}: {
  game: Pick<LibraryItem, 'id' | 'saveStatus'>
  store?: string | null
  className?: string
}) {
  const gone = useSaveFolderGone(game.id)
  return (
    <SaveStatus
      status={gone ? 'missing' : (game.saveStatus ?? 'local')}
      store={store}
      className={className}
    />
  )
}

/** The line itself (dot + words). Problems colour for a conflict or a missing folder; saves colour for a copy. */
export function SaveStatus({
  status,
  store,
  className,
}: {
  status: Status | 'missing'
  store?: string | null
  className?: string
}) {
  // The beta has no Cloud, so "Local only" says nothing: the chip is left out (the store stays).
  if (__BETA__ && status === 'local')
    return store ? (
      <span className={cn('sh-save-status', className)}>{store}</span>
    ) : null
  return (
    <span
      className={cn('sh-save-status', `sh-save-status--${status}`, className)}
    >
      <span className="sh-save-status__dot" aria-hidden="true" />
      {store ? `${store} · ` : ''}
      {saveStatusWords(status)}
    </span>
  )
}
