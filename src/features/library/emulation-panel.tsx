import { useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Button } from '@/components/feedback/button'
import { SelectField } from '@/features/settings/settings-controls'
import { emulationIpc, type EmulationGameDetails } from '@/lib/emulation-ipc'
import type { LibrarySource } from '@/lib/ipc'

export function EmulationPanel({ sources }: { sources: LibrarySource[] }) {
  const emulated = sources.filter(
    (source) => source.sourceTypeId === 'emulation',
  )
  if (emulated.length === 0) return null

  return (
    <div>
      {emulated.map((source) => (
        <EmulationAssociation
          associationId={source.gameSourceId}
          key={source.gameSourceId}
        />
      ))}
    </div>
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
      <p className="sh-set-error" role="alert">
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
    <form className="sh-set-form" onSubmit={submit}>
      <div className="emulation-summary">
        <strong>{details.importedTitle}</strong>
        <span>{details.platform}</span>
        <span>{details.sourceLabel}</span>
      </div>
      <SelectField
        label="Emulator"
        value={profileId}
        options={details.compatibleProfiles.map((profile) => ({
          value: profile.id,
          label:
            profile.status === 'available'
              ? profile.name
              : `${profile.name} · ${profile.status === 'invalid' ? 'needs fixing in Settings' : 'not found'}`,
        }))}
        onChange={setProfileId}
        hint={chosenProfile?.statusMessage}
      />
      <SelectField
        label="Game file"
        value={romFileId}
        options={details.files.map((file) => ({
          value: file.id,
          disabled: !file.available,
          label: [
            file.relativePath,
            file.discNumber ? `Disc ${file.discNumber}` : null,
            file.isPlaylist ? 'All discs' : null,
            file.available ? null : 'Missing',
          ]
            .filter(Boolean)
            .join(' · '),
        }))}
        onChange={setRomFileId}
        hint="Saving this choice does not start the game."
      />
      {save.isError ? (
        <p className="sh-set-error" role="alert">
          {message(save.error, 'The choice could not be saved.')}
        </p>
      ) : null}
      {save.isSuccess ? (
        <p className="sh-set-note" role="status">
          Saved.
        </p>
      ) : null}
      <div className="sh-set-form__foot sh-srule__end">
        <Button
          type="submit"
          variant="primary"
          busy={save.isPending}
          busyLabel="Saving…"
          disabled={!canSave}
        >
          Save
        </Button>
      </div>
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
