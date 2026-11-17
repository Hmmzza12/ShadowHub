import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { Button } from '@/components/feedback/button'
import { useLibraryCounts } from '@/features/shell/shell-data'
import { metadataError, metadataIpc } from '@/lib/metadata-ipc'
import { CatalogueAdd } from './catalogue-add'
import { whileBusy } from '@/lib/poll'

/**
 * Library tools behind the toolbar's "···": add a personal game, add from the catalogue, and
 * refresh metadata and artwork. Unchanged from before the redesign; their own screens come later.
 */
export function LibraryTools() {
  const navigate = useNavigate()
  const hidden = useLibraryCounts().data?.hidden ?? 0
  const [title, setTitle] = useState('')
  const client = useQueryClient()
  const add = useMutation({
    mutationFn: () => metadataIpc.add(title),
    onSuccess: async () => {
      setTitle('')
      await client.invalidateQueries({ queryKey: ['library'] })
    },
  })
  const progress = useQuery({
    queryKey: ['metadata', 'progress'],
    queryFn: metadataIpc.progress,
    refetchInterval: whileBusy(1500),
    retry: false,
  })
  const refresh = useMutation({
    mutationFn: () => metadataIpc.refresh(),
    onSuccess: () => client.invalidateQueries({ queryKey: ['metadata'] }),
  })
  const cancel = useMutation({
    mutationFn: metadataIpc.cancel,
    onSuccess: () => client.invalidateQueries({ queryKey: ['metadata'] }),
  })
  return (
    <div className="collection-toolbar sh-library-tools" id="sh-library-tools">
      {hidden > 0 ? (
        <Button
          variant="secondary"
          onClick={() =>
            void navigate({ to: '/library', search: { filter: 'hidden' } })
          }
        >
          Hidden games · {hidden.toLocaleString()}
        </Button>
      ) : null}
      <details>
        <summary>Add a personal collection game</summary>
        <form
          className="inline-form"
          onSubmit={(e) => {
            e.preventDefault()
            add.mutate()
          }}
        >
          <label>
            Game title
            <input
              required
              maxLength={512}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </label>
          <button disabled={!title.trim() || add.isPending}>
            Add to wishlist
          </button>
        </form>
        <p>
          No ownership or installation is implied. Open Details → Fix match to
          link a catalogue entry.
        </p>
        {add.isError && <p role="alert">{metadataError(add.error)}</p>}
      </details>
      <CatalogueAdd />
      <div className="metadata-progress">
        <button
          type="button"
          disabled={progress.data?.running || refresh.isPending}
          onClick={() => refresh.mutate()}
        >
          Refresh metadata & artwork
        </button>
        {progress.data?.running && (
          <button
            type="button"
            disabled={cancel.isPending}
            onClick={() => cancel.mutate()}
          >
            Cancel refresh
          </button>
        )}
        <span role="status" aria-label="Metadata refresh progress">
          {progress.data && progress.data.total > 0
            ? `${progress.data.cancelled ? 'Cancelled · ' : ''}${progress.data.completed}/${progress.data.total} provider jobs · ${progress.data.failed} failed · ${progress.data.needsMatch} need a match${progress.data.currentProvider ? ` · ${progress.data.currentProvider}` : ''}`
            : 'Cached data is available offline.'}
        </span>
      </div>
      {(refresh.isError || cancel.isError || progress.data?.errorCode) && (
        <p role="alert">
          {progress.data?.errorCode ??
            metadataError(refresh.error ?? cancel.error)}
          . Check provider credentials in Settings or fix the match in game
          details.
        </p>
      )}
    </div>
  )
}
