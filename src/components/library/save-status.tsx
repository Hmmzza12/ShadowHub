import type { SaveStatus as Status } from '@/lib/ipc'
import { cn } from '@/lib/utils'
import { saveStatusWords } from './game-text'
import './library.css'

/**
 * The one save status line (dot + words) used by tiles, list rows and the detail pane. Problems
 * colour only for a conflict; saves colour marks a backup or a Cloud copy.
 */
export function SaveStatus({
  status,
  store,
  className,
}: {
  status: Status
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
