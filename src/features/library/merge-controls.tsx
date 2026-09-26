import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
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
      <p>{selected.length} games selected</p>
      {!confirm ? (
        <button
          type="button"
          className="text-action"
          disabled={selected.length < 2}
          onClick={() => setConfirm(true)}
        >
          Merge selected games
        </button>
      ) : (
        <section aria-label="Merge confirmation">
          <h2>Combine these library records?</h2>
          <ul>
            {selected.map((game) => (
              <li key={game.id}>
                {game.title} (
                {game.sources.map((source) => source.sourceLabel).join(', ')})
              </li>
            ))}
          </ul>
          <p>
            The first selected record survives. User-authored titles win;
            conflicting original values remain in the saved history. All
            sources, installations, and sessions are kept. You can split
            associations later.
          </p>
          <button
            type="button"
            className="primary-action"
            disabled={merge.isPending}
            onClick={() => merge.mutate()}
          >
            {merge.isPending ? 'Merging…' : 'Confirm merge'}
          </button>
          <button
            type="button"
            className="text-action"
            disabled={merge.isPending}
            onClick={() => setConfirm(false)}
          >
            Cancel merge
          </button>
        </section>
      )}
      <button
        type="button"
        className="text-action"
        disabled={merge.isPending}
        onClick={() => {
          setConfirm(false)
          onClear()
        }}
      >
        Clear selection
      </button>
      {merge.isError ? (
        <p role="alert" className="form-error">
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
