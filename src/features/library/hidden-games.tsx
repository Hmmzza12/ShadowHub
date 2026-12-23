import { useEffect, useRef } from 'react'
import { Button } from '@/components/feedback/button'
import { storeLabel } from '@/components/library/game-text'
import type { LibraryItem } from '@/lib/ipc'
import { useShowInLibrary } from './show-in-library'
import './hidden-games.css'

/** Library › Hidden games: each hidden game with "Show in library". */
export function HiddenGamesList({
  items,
  hasNextPage,
  isFetchingNextPage,
  onMore,
}: {
  items: LibraryItem[]
  hasNextPage: boolean
  isFetchingNextPage: boolean
  onMore: () => void
}) {
  const show = useShowInLibrary()
  // The game shown again leaves this list, and its button with it: focus goes to the next one, in the same place.
  const box = useRef<HTMLUListElement>(null)
  const gone = useRef<{ id: string; at: number } | null>(null)
  useEffect(() => {
    if (!gone.current || items.some((game) => game.id === gone.current!.id))
      return
    const { at } = gone.current
    gone.current = null
    if (document.activeElement && document.activeElement !== document.body)
      return
    const buttons = box.current?.querySelectorAll('button')
    buttons?.[Math.min(at, buttons.length - 1)]?.focus({ preventScroll: true })
  }, [items])
  return (
    <div className="sh-hidden">
      <p className="sh-hidden__lead">
        Hidden games stay on this PC and keep their saves and play time. They
        are left out of the library and its counts until you show them again.
      </p>
      <ul className="sh-hidden__list" aria-label="Hidden games" ref={box}>
        {items.map((game, at) => (
          <li key={game.id} className="sh-hidden__row">
            <span className="sh-hidden__text">
              <span className="sh-hidden__title">{game.title}</span>
              {storeLabel(game) ? (
                <span className="sh-hidden__meta">{storeLabel(game)}</span>
              ) : null}
            </span>
            <Button
              variant="secondary"
              busy={show.isPending && show.variables?.id === game.id}
              busyLabel="Showing…"
              aria-label={`Show ${game.title} in the library`}
              onClick={() => {
                gone.current = { id: game.id, at }
                show.mutate(game)
              }}
            >
              Show in library
            </Button>
          </li>
        ))}
      </ul>
      {show.error ? (
        <p className="sh-hidden__error" role="alert">
          {failure(show.error)}
        </p>
      ) : null}
      {hasNextPage ? (
        <Button
          variant="ghost"
          busy={isFetchingNextPage}
          busyLabel="Loading…"
          onClick={onMore}
        >
          Show more
        </Button>
      ) : null}
    </div>
  )
}

function failure(cause: unknown) {
  return typeof cause === 'string' && cause.length > 0
    ? cause
    : 'That game could not be shown again. Try again.'
}
