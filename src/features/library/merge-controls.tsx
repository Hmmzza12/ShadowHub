import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Button } from '@/components/feedback/button'
import { libraryIpc, type LibraryItem } from '@/lib/ipc'

export function MergeControls({
  selected,
  revision,
  onClear,
}: {
  selected: LibraryItem[]
  revision: number
  onClear: () => void
}) {
  const [confirm, setConfirm] = useState(false)
  const client = useQueryClient()
  const merge = useMutation({
    mutationFn: () =>
      libraryIpc.merge(
        selected.map((game) => game.id),
        revision,
        true,
      ),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ['library'] })
      onClear()
      setConfirm(false)
    },
  })
  if (!selected.length) return null
  return (
    <section className="merge-controls" aria-label="Selected games">
      <p>
        {selected.length} {selected.length === 1 ? 'game' : 'games'} selected
      </p>
      {!confirm ? (
        <Button
          variant="ghost"
          disabled={selected.length < 2}
          onClick={() => setConfirm(true)}
        >
          Merge selected games
        </Button>
      ) : (
        <section
          className="merge-controls__ask"
          aria-label="Merge confirmation"
        >
          <h2>Combine these into one game?</h2>
          <ul>
            {selected.map((game) => (
              <li key={game.id}>
                {game.title} (
                {game.sources.map((source) => source.sourceLabel).join(', ')})
              </li>
            ))}
          </ul>
          <p>
            The first one you picked stays. Titles you wrote yourself are kept,
            and so are all stores, installs and play time. You can split them
            again later.
          </p>
          <div className="merge-controls__do">
            <Button
              variant="primary"
              disabled={merge.isPending}
              onClick={() => merge.mutate()}
            >
              {merge.isPending ? 'Merging…' : 'Confirm merge'}
            </Button>
            <Button
              variant="ghost"
              disabled={merge.isPending}
              onClick={() => setConfirm(false)}
            >
              Cancel merge
            </Button>
          </div>
        </section>
      )}
      {confirm ? null : (
        <Button variant="ghost" onClick={onClear}>
          Clear selection
        </Button>
      )}
      {merge.isError ? (
        <p role="alert" className="sh-set-error">
          {mergeError(merge.error)}
        </p>
      ) : null}
    </section>
  )
}

function mergeError(error: unknown) {
  return typeof error === 'string'
    ? error
    : 'Games could not be merged. Refresh and try again.'
}
