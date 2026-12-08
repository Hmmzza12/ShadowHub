import { useDeferredValue, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Button } from '@/components/feedback/button'
import { ModalDialog } from '@/components/feedback/modal-dialog'
import { CachedArtwork } from '@/features/library/cached-artwork'
import { libraryIpc } from '@/lib/ipc'
import './profile.css'

/** Picks one game of the library: a search box and the matching games with their covers. */
export function GamePicker({
  open,
  title,
  description,
  skip = [],
  onPick,
  onCancel,
}: {
  open: boolean
  title: string
  description?: string
  /** Games that are already chosen. */
  skip?: string[]
  onPick: (gameId: string) => void
  onCancel: () => void
}) {
  const [term, setTerm] = useState('')
  const search = useDeferredValue(term.trim().toLowerCase())
  const games = useQuery({
    queryKey: ['profile', 'picker', search],
    queryFn: () => libraryIpc.page(0, 40, 'all', search),
    enabled: open,
    staleTime: 10_000,
    retry: false,
  })
  const items = (games.data?.items ?? []).filter(
    (game) => !skip.includes(game.id),
  )
  return (
    <ModalDialog
      open={open}
      title={title}
      description={description}
      onCancel={onCancel}
      layout="wide"
      actions={
        <Button variant="ghost" data-safe-choice onClick={onCancel}>
          Cancel
        </Button>
      }
    >
      <div className="sh-gamepick">
        <input
          className="sh-input"
          type="search"
          aria-label="Search your games"
          placeholder="Search your games"
          value={term}
          onChange={(event) => setTerm(event.target.value)}
        />
        {games.isPending ? <p role="status">Looking…</p> : null}
        {games.isSuccess && items.length === 0 ? (
          <p role="status">No game matches.</p>
        ) : null}
        <ul className="sh-gamepick__list" aria-label="Games">
          {items.map((game) => (
            <li key={game.id}>
              <button
                type="button"
                className="sh-gamepick__item"
                onClick={() => {
                  setTerm('')
                  onPick(game.id)
                }}
              >
                <span className="sh-gamepick__thumb" aria-hidden="true">
                  {game.coverId ? (
                    <CachedArtwork id={game.coverId} alt="" fallback={null} />
                  ) : null}
                </span>
                <span>{game.title}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </ModalDialog>
  )
}
