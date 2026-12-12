import type { ProfileState } from '@/features/shell/shell-data'
import { cn } from '@/lib/utils'
import './plus-badge.css'

/**
 * The small "PLUS" mark for a Cloud Plus account. It is drawn only while the plan is Plus: never for
 * Local, Free or Cloud, while offline (the plan is unknown), or in a beta build (which has no Cloud).
 */
export function PlusBadge({
  state,
  className,
}: {
  state: ProfileState
  className?: string
}) {
  if (__BETA__ || state.kind !== 'plus') return null
  return (
    <span className={cn('sh-plus-badge', className)} title="Cloud Plus">
      PLUS
    </span>
  )
}
