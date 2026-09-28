import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import {
  metadataIpc,
  metadataError,
  type CatalogueMatch,
} from '@/lib/metadata-ipc'
import { CachedArtwork } from './cached-artwork'

export function CatalogueAdd() {
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<CatalogueMatch | null>(null)
  const client = useQueryClient()
  const search = useMutation({
    mutationFn: () => metadataIpc.search('igdb', query),
  })
  const add = useMutation({
    mutationFn: async () => {
      const id = await metadataIpc.add(selected!.displayName)
      try {
        const details = await metadataIpc.details(id)
        await metadataIpc.match(
          id,
          'igdb',
          selected!.providerMatchId,
          details.revision,
        )
      } catch {
        throw 'The wishlist game was saved, but its catalogue link failed. Open its Details → Fix match to retry; do not add it again.'
      }
    },
    onSettled: () => client.invalidateQueries({ queryKey: ['library'] }),
    onSuccess: () => setSelected(null),
  })
  return (
    <details>
      <summary>Search catalogue & add</summary>
      <form
        className="inline-form"
        onSubmit={(e) => {
          e.preventDefault()
          setSelected(null)
          search.mutate()
        }}
      >
        <label>
          IGDB catalogue title
          <input
            value={query}
            required
            maxLength={256}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <button disabled={search.isPending || add.isPending}>
          {search.isPending ? 'Searching…' : 'Search catalogue'}
        </button>
      </form>
      <p>
        Requires optional IGDB credentials in Settings. You can always add a
        title manually instead.
      </p>
      <div className="match-results">
        {search.data?.map((c) => (
          <button
            type="button"
            key={c.providerMatchId}
            disabled={add.isPending}
            onClick={() => {
              setSelected(c)
              add.reset()
            }}
          >
            <CachedArtwork preview={c.coverUrl} alt={c.displayName} />
            <strong>{c.displayName}</strong>
            <span>
              {c.releaseDate
                ? new Date(c.releaseDate * 1000).getUTCFullYear()
                : 'Year unknown'}{' '}
              · {c.platforms.join(', ') || 'Platform unknown'} · IGDB
            </span>
          </button>
        ))}
      </div>
      {search.isSuccess && search.data.length === 0 && (
        <p>No catalogue matches.</p>
      )}
      {selected && (
        <div className="confirmation">
          <p>
            Add {selected.displayName} to your wishlist and link this IGDB
            match? This does not mark it owned.
          </p>
          <button
            type="button"
            disabled={add.isPending || add.isError}
            onClick={() => add.mutate()}
          >
            Confirm catalogue addition
          </button>
          <button
            type="button"
            disabled={add.isPending}
            onClick={() => setSelected(null)}
          >
            Cancel
          </button>
        </div>
      )}
      {add.isSuccess && (
        <p role="status">
          Added to your wishlist. Open Details to choose artwork or edit
          metadata.
        </p>
      )}
      {(search.isError || add.isError) && (
        <p role="alert">{metadataError(search.error ?? add.error)}</p>
      )}
    </details>
  )
}
