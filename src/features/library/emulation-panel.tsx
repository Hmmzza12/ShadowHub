import { useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { emulationIpc, type EmulationGameDetails } from '@/lib/emulation-ipc'
import type { LibrarySource } from '@/lib/ipc'

export function EmulationPanel({ sources }: { sources: LibrarySource[] }) {
  const emulated = sources.filter(
    (source) => source.sourceTypeId === 'emulation',
  )
  if (emulated.length === 0) return null

  return (
    <section
      className="emulation-details"
      aria-labelledby="emulation-details-title"
    >
      <div className="detail-section-heading">
        <div>
          <p className="eyebrow">Local emulation</p>
          <h3 id="emulation-details-title">ROM and emulator</h3>
        </div>
      </div>
      {emulated.map((source) => (
        <EmulationAssociation
          associationId={source.gameSourceId}
          key={source.gameSourceId}
        />
      ))}
    </section>
  )
}

function EmulationAssociation({ associationId }: { associationId: string }) {
  const details = useQuery({
    queryKey: ['emulation', 'details', associationId],
    queryFn: () => emulationIpc.details(associationId),
    retry: false,
  })

  if (details.isPending) return <p role="status">Loading emulation details…</p>
  if (details.isError) {
    return (
      <p className="form-error" role="alert">
        {message(details.error, 'Emulation details could not be loaded.')}
      </p>
    )
  }
  return <PreferenceForm details={details.data} />
}

function PreferenceForm({ details }: { details: EmulationGameDetails }) {
  const client = useQueryClient()
  const [profileId, setProfileId] = useState(details.selectedProfileId)
  const [romFileId, setRomFileId] = useState(
    details.selectedRomFileId ?? firstAvailable(details),
  )
  const save = useMutation({
    mutationFn: () =>
      emulationIpc.prefer(details.associationId, profileId, romFileId),
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries({
          queryKey: ['emulation', 'details', details.associationId],
        }),
        client.invalidateQueries({ queryKey: ['launch', 'choices'] }),
      ])
    },
  })
  const chosenProfile = details.compatibleProfiles.find(
    (profile) => profile.id === profileId,
  )
  const chosenFile = details.files.find((file) => file.id === romFileId)
  const canSave =
    !!chosenProfile &&
    chosenProfile.status === 'available' &&
    !!chosenFile?.available

  function submit(event: FormEvent) {
    event.preventDefault()
    save.reset()
    save.mutate()
  }

  return (
    <form className="emulation-preference" onSubmit={submit}>
      <div className="emulation-summary">
        <strong>{details.importedTitle}</strong>
        <span>{details.platform}</span>
        <span>{details.sourceLabel}</span>
      </div>
      <label htmlFor={`emulator-${details.associationId}`}>
        Emulator profile
      </label>
      <select
        id={`emulator-${details.associationId}`}
        value={profileId}
        onChange={(event) => setProfileId(event.target.value)}
      >
        {details.compatibleProfiles.map((profile) => (
          <option key={profile.id} value={profile.id}>
            {profile.name} · {profile.status}
          </option>
        ))}
      </select>
      {chosenProfile?.statusMessage ? (
        <p className="field-help">{chosenProfile.statusMessage}</p>
      ) : null}

      <label htmlFor={`rom-${details.associationId}`}>ROM or playlist</label>
      <select
        id={`rom-${details.associationId}`}
        value={romFileId}
        onChange={(event) => setRomFileId(event.target.value)}
      >
        {details.files.map((file) => (
          <option key={file.id} value={file.id} disabled={!file.available}>
            {file.relativePath}
            {file.discNumber ? ` · Disc ${file.discNumber}` : ''}
            {file.isPlaylist ? ' · Playlist' : ''}
            {!file.available ? ' · Missing' : ''}
          </option>
        ))}
      </select>
      <p className="field-help">
        The platform identity above is retained for metadata matching. Saving
        this choice does not start the emulator.
      </p>
      {save.isError ? (
        <p className="form-error" role="alert">
          {message(save.error, 'The launch preference could not be saved.')}
        </p>
      ) : null}
      {save.isSuccess ? (
        <p className="form-success" role="status">
          Emulation launch preference saved.
        </p>
      ) : null}
      <button
        className="text-action"
        type="submit"
        disabled={!canSave || save.isPending}
      >
        {save.isPending ? 'Saving…' : 'Save emulation preference'}
      </button>
    </form>
  )
}

function firstAvailable(details: EmulationGameDetails) {
  return details.files.find((file) => file.available)?.id ?? ''
}

function message(error: unknown, fallback: string) {
  return typeof error === 'string'
    ? error
    : error instanceof Error
      ? error.message
      : fallback
}
