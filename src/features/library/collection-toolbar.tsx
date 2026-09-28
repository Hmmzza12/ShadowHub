import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { metadataError, metadataIpc } from '@/lib/metadata-ipc'
import { CatalogueAdd } from './catalogue-add'

export function CollectionToolbar({
  filter,
  search,
  onFilter,
  onSearch,
}: {
  filter: string
  search: string
  onFilter: (value: string) => void
  onSearch: (value: string) => void
}) {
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
    refetchInterval: 1500,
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
    <div className="collection-toolbar">
      <div className="collection-filters">
        <label>
          Collection
          <select value={filter} onChange={(e) => onFilter(e.target.value)}>
            {[
              ['all', 'All'],
              ['installed', 'Installed'],
              ['owned', 'Owned'],
              ['favorites', 'Favorites'],
              ['wanted', 'Wishlist'],
              ['backlog', 'Backlog'],
              ['playing', 'Playing'],
              ['completed', 'Completed'],
              ['hidden', 'Hidden'],
            ].map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Search library
          <input
            type="search"
            maxLength={256}
            value={search}
            onChange={(e) => onSearch(e.target.value)}
          />
        </label>
      </div>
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
