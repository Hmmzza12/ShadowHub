import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { libraryIpc, type LibraryItem } from '@/lib/ipc'
import { PlayPanel } from './play-panel'
import { MetadataPanel } from './metadata-panel'
import { metadataIpc } from '@/lib/metadata-ipc'
import { EmulationPanel } from './emulation-panel'
import { emulationIpc } from '@/lib/emulation-ipc'
import { AchievementPanel } from './achievement-panel'
import { LocalAchievements } from './local-achievements'
import { ExtensionActions } from './extension-actions'
import { SaveManagement } from '@/features/saves/save-management'
import { CloudSaves } from '@/features/cloud/cloud-saves'
import { RestorePoints } from '@/features/cloud/restore-points'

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
  const details = useQuery({
    queryKey: ['metadata', 'details', game.id],
    queryFn: () => metadataIpc.details(game.id),
    retry: false,
  })
  const emulationAssociation = game.sources.find(
    (source) => source.sourceTypeId === 'emulation',
  )?.gameSourceId
  const emulationContext = useQuery({
    queryKey: ['emulation', 'details', emulationAssociation],
    queryFn: () => emulationIpc.details(emulationAssociation!),
    enabled: !!emulationAssociation,
    retry: false,
  })
  const currentRevision = details.data?.revision ?? revision
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => element?.close()
  }, [])
  const prefer = useMutation({
    mutationFn: (id: string | null) =>
      libraryIpc.prefer(game.id, id, currentRevision),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ['library'] })
      onClose()
    },
  })
  const split = useMutation({
    mutationFn: () =>
      libraryIpc.split(game.id, selected, currentRevision, true),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ['library'] })
      onClose()
    },
  })
  return (
    <dialog
      ref={dialog}
      onCancel={(event) => {
        event.preventDefault()
        if (!split.isPending && !prefer.isPending) onClose()
      }}
      className="game-associations"
      aria-label={`Sources for ${game.title}`}
    >
      <h2>{details.data?.title ?? game.title}</h2>
      <div className="badge-row">
        {game.sources.map((source) => (
          <span className="source-badge" key={source.gameSourceId}>
            {source.sourceLabel} · {sourceState(game, source.gameSourceId)}
          </span>
        ))}
      </div>
      <button type="button" className="detail-close" onClick={onClose}>
        Close details
      </button>
      <MetadataPanel
        gameId={game.id}
        platformHint={emulationContext.data?.platform}
      >
        {game.sources.length ? (
          <PlayPanel game={game} />
        ) : (
          <details>
            <summary>Local playtime · no source available to launch</summary>
            <PlayPanel game={game} />
          </details>
        )}
      </MetadataPanel>
      <AchievementPanel gameId={game.id} />
      <LocalAchievements
        gameId={game.id}
        gameTitle={details.data?.title ?? game.title}
      />
      <ExtensionActions gameId={game.id} />
      <SaveManagement
        gameId={game.id}
        gameTitle={details.data?.title ?? game.title}
        sources={game.sources}
      />
      <EmulationPanel sources={game.sources} />
      <CloudSaves gameId={game.id} />
      <RestorePoints gameId={game.id} />
      <details className="source-management">
        <summary>Sources and identity management</summary>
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
              <span className="association-state">
                {sourceState(game, source.gameSourceId)} / {source.ownership}
              </span>
            </span>
          </label>
        ))}
        <label htmlFor="preferred-source">Preferred launch source</label>
        <select
          id="preferred-source"
          value={game.preferredSourceId ?? ''}
          disabled={prefer.isPending || split.isPending}
          onChange={(event) => prefer.mutate(event.target.value || null)}
        >
          <option value="">No preference</option>
          {game.sources.map((source) => (
            <option key={source.gameSourceId} value={source.gameSourceId}>
              {source.sourceLabel} ({source.externalId})
            </option>
          ))}
        </select>
        <p>Saving a preference does not launch a game.</p>
        {prefer.isError ? (
          <p role="alert" className="form-error">
            {errorMessage(prefer.error)}
          </p>
        ) : null}
        <p>
          Splitting creates a new game from the selected sources. Installations
          follow their source. Existing play sessions and archived title
          conflicts stay with the original record. User-authored titles are
          copied safely; automatic matching will respect the split.
        </p>
        {confirm ? (
          <div>
            <p role="status">
              Separate {selected.length} selected source associations?
            </p>
            <button
              type="button"
              className="primary-action"
              disabled={split.isPending || prefer.isPending}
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
              selected.length === 0 ||
              selected.length >= game.sources.length ||
              prefer.isPending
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
      </details>
    </dialog>
  )
}
function sourceState(game: LibraryItem, id: string) {
  const installations = game.installations.filter(
    (installation) => installation.gameSourceId === id,
  )
  return installations.some(
    (installation) => installation.state === 'installed',
  )
    ? 'Installed'
    : installations.some((installation) => installation.state === 'unknown')
      ? 'Install state unknown'
      : 'Not installed'
}
function errorMessage(error: unknown) {
  return typeof error === 'string'
    ? error
    : 'The sources could not be split. Refresh the library and try again.'
}
