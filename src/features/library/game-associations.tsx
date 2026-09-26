import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { libraryIpc, type LibraryItem } from '@/lib/ipc'

export function GameAssociations({
  game,
  revision,
  onClose,
}: {
  game: LibraryItem
  revision: number
  onClose: () => void
}) {
  const [selected, setSelected] = useState<string[]>([])
  const [confirm, setConfirm] = useState(false)
  const client = useQueryClient()
  const split = useMutation({
    mutationFn: () => libraryIpc.split(game.id, selected, revision, true),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ['library'] })
      onClose()
    },
  })
  return (
    <section
      className="game-associations"
      aria-label={`Sources for ${game.title}`}
    >
      <h2>{game.title}</h2>
      <p>{game.sources.length} source associations</p>
      {game.sources.map((source) => (
        <label className="association-row" key={source.gameSourceId}>
          <input
            type="checkbox"
            checked={selected.includes(source.gameSourceId)}
            disabled={split.isPending || game.sources.length < 2}
            onChange={() => {
              setConfirm(false)
              setSelected((current) =>
                current.includes(source.gameSourceId)
                  ? current.filter((id) => id !== source.gameSourceId)
                  : [...current, source.gameSourceId],
              )
            }}
            aria-label={`Separate ${source.sourceLabel} ${source.externalId}`}
          />
          <span>
            {source.sourceLabel} <code>{source.externalId}</code>
          </span>
        </label>
      ))}
      <p>
        Splitting creates a new game from the selected sources. Installations
        follow their source. Existing play sessions and archived title conflicts
        stay with the original record. User-authored titles are copied safely;
        automatic matching will respect the split.
      </p>
      {confirm ? (
        <div>
          <p role="status">
            Separate {selected.length} selected source associations?
          </p>
          <button
            type="button"
            className="primary-action"
            disabled={split.isPending}
            onClick={() => split.mutate()}
          >
            {split.isPending ? 'Splitting…' : 'Confirm split'}
          </button>
          <button
            type="button"
            className="text-action"
            disabled={split.isPending}
            onClick={() => setConfirm(false)}
          >
            Cancel split
          </button>
        </div>
      ) : (
        <button
          type="button"
          className="text-action"
          disabled={
            selected.length === 0 || selected.length >= game.sources.length
          }
          onClick={() => setConfirm(true)}
        >
          Split selected sources
        </button>
      )}
      <button
        type="button"
        className="text-action"
        disabled={split.isPending}
        onClick={onClose}
      >
        Close details
      </button>
      {split.isError ? (
        <p role="alert" className="form-error">
          {errorMessage(split.error)}
        </p>
      ) : null}
    </section>
  )
}
function errorMessage(error: unknown) {
  return typeof error === 'string'
    ? error
    : 'The sources could not be split. Refresh the library and try again.'
}
