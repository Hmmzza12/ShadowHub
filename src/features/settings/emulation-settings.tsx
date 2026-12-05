import { useMemo, useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  emulationIpc,
  type EmulatorPreset,
  type EmulatorProfile,
  type EmulatorProfileInput,
  type RomSource,
  type RomSourceInput,
} from '@/lib/emulation-ipc'
import { sourceIpc } from '@/lib/ipc'
import './settings-tools.css'

const EMULATION_KEY = ['settings', 'emulation'] as const
const emptyProfile: EmulatorProfileInput = {
  id: null,
  name: '',
  presetKind: null,
  platform: '',
  executablePath: '',
  argumentTemplate: '"{rom}"',
  workingDirectory: null,
  supportedExtensions: [],
}
const emptySource: RomSourceInput = {
  id: null,
  label: '',
  directoryPath: '',
  platform: '',
  emulatorProfileId: '',
  supportedExtensions: [],
  recursive: true,
  enabled: true,
}

export function EmulationSettings() {
  const client = useQueryClient()
  const profiles = useQuery({
    queryKey: [...EMULATION_KEY, 'profiles'],
    queryFn: emulationIpc.profiles,
    retry: false,
  })
  const sources = useQuery({
    queryKey: [...EMULATION_KEY, 'sources'],
    queryFn: emulationIpc.sources,
    retry: false,
  })
  const presets = useQuery({
    queryKey: [...EMULATION_KEY, 'presets'],
    queryFn: emulationIpc.presets,
    staleTime: Infinity,
    retry: false,
  })
  const scanStatus = useQuery({
    queryKey: ['sources', 'emulation-status'],
    queryFn: sourceIpc.statuses,
    refetchInterval: 1_000,
    retry: false,
  })
  const active = scanStatus.data?.find(
    (status) =>
      status.sourceInstanceId === 'emulation-local' &&
      (status.state === 'queued' || status.state === 'running'),
  )
  const latest = scanStatus.data?.find(
    (status) => status.sourceInstanceId === 'emulation-local',
  )
  const scan = useMutation({
    mutationFn: () => sourceIpc.start('emulation-local'),
    onSuccess: () =>
      client.invalidateQueries({ queryKey: ['sources', 'emulation-status'] }),
  })
  const cancel = useMutation({
    mutationFn: () => sourceIpc.cancel(active?.runId ?? ''),
    onSuccess: () =>
      client.invalidateQueries({ queryKey: ['sources', 'emulation-status'] }),
  })

  async function refresh() {
    await Promise.all([
      client.invalidateQueries({ queryKey: EMULATION_KEY }),
      client.invalidateQueries({ queryKey: ['sources'] }),
      client.invalidateQueries({ queryKey: ['library'] }),
    ])
  }

  return (
    <section
      className="settings-tools emulation-page"
      aria-labelledby="emulation-title"
    >
      <h2 id="emulation-title" className="sr-only">
        Emulation
      </h2>
      <p className="settings-tools__lead">
        Play your own ROMs through the emulators on this PC. Emulator paths and
        ROM folders stay local. SHADOW HUB never bundles emulators, downloads
        ROMs or BIOS files, or runs a shell command.
      </p>
      {profiles.isError || sources.isError || presets.isError ? (
        <p className="form-error" role="alert">
          Emulation settings could not be loaded.
        </p>
      ) : null}
      {profiles.isPending || sources.isPending || presets.isPending ? (
        <p role="status">Loading emulation settings…</p>
      ) : (
        <div className="emulation-settings-grid">
          <ProfileList
            profiles={profiles.data ?? []}
            presets={presets.data ?? []}
            onSaved={refresh}
          />
          <SourceList
            profiles={profiles.data ?? []}
            sources={sources.data ?? []}
            onSaved={refresh}
          />
          <Systems
            profiles={profiles.data ?? []}
            sources={sources.data ?? []}
          />
        </div>
      )}
      <div className="source-control">
        <div>
          <h3>ROM library refresh</h3>
          <p>
            {latest
              ? `${label(latest.state)} · ${latest.committedObservations.toLocaleString()} committed`
              : 'Never refreshed'}
          </p>
          {latest?.errorMessage ? (
            <p className="form-error" role="status">
              {latest.errorMessage}
            </p>
          ) : null}
          {scan.isError || cancel.isError ? (
            <p className="form-error" role="alert">
              {error(scan.error ?? cancel.error)}
            </p>
          ) : null}
        </div>
        <div className="form-actions">
          <button
            className="primary-action"
            type="button"
            disabled={
              !sources.data?.some((source) => source.enabled) || !!active
            }
            onClick={() => scan.mutate()}
          >
            {active ? 'Scanning…' : 'Scan ROM directories'}
          </button>
          {active ? (
            <button
              className="text-action danger"
              type="button"
              disabled={cancel.isPending || active.cancellationRequested}
              onClick={() => cancel.mutate()}
            >
              {active.cancellationRequested ? 'Cancelling…' : 'Cancel scan'}
            </button>
          ) : null}
        </div>
      </div>
    </section>
  )
}

function ProfileList({
  profiles,
  presets,
  onSaved,
}: {
  profiles: EmulatorProfile[]
  presets: EmulatorPreset[]
  onSaved: () => Promise<void>
}) {
  const [draft, setDraft] = useState<EmulatorProfileInput | null>(null)
  return (
    <section aria-labelledby="emulator-profiles-title">
      <h3 id="emulator-profiles-title" className="settings-tools__label">
        Emulators on this PC
      </h3>
      <p className="field-help">
        Each emulator describes one program, its system and a safe argument
        template.
      </p>
      {profiles.length === 0 ? <p>No emulator profiles configured.</p> : null}
      {profiles.map((profile) => (
        <div className="source-control tool-row" key={profile.id}>
          <div>
            <h3>{profile.name}</h3>
            <p>
              <span
                className={`tool-dot tool-dot--${profile.status}`}
                aria-hidden="true"
              />
              {profile.platform} · {profile.status}
              {profile.statusMessage ? ` — ${profile.statusMessage}` : ''}
            </p>
            <p className="path-value">{profile.executablePath}</p>
          </div>
          <button
            type="button"
            className="text-action"
            onClick={() => setDraft(profile)}
          >
            Edit profile
          </button>
        </div>
      ))}
      {draft ? (
        <ProfileForm
          initial={draft}
          presets={presets}
          onCancel={() => setDraft(null)}
          onSaved={async () => {
            setDraft(null)
            await onSaved()
          }}
        />
      ) : (
        <button
          className="text-action"
          type="button"
          onClick={() => setDraft(emptyProfile)}
        >
          Add emulator profile
        </button>
      )}
    </section>
  )
}

function ProfileForm({
  initial,
  presets,
  onCancel,
  onSaved,
}: {
  initial: EmulatorProfileInput
  presets: EmulatorPreset[]
  onCancel: () => void
  onSaved: () => Promise<void>
}) {
  const [draft, setDraft] = useState(initial)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const save = useMutation({
    mutationFn: (profile: EmulatorProfileInput) =>
      emulationIpc.saveProfile(profile),
    onSuccess: onSaved,
  })
  const remove = useMutation({
    mutationFn: () => emulationIpc.deleteProfile(initial.id!),
    onSuccess: onSaved,
  })
  const preset = presets.find((value) => value.id === draft.presetKind)
  function submit(event: FormEvent) {
    event.preventDefault()
    save.mutate(draft)
  }
  return (
    <form className="settings-form emulation-form" onSubmit={submit}>
      <label htmlFor="emulator-preset">Starting preset</label>
      <select
        id="emulator-preset"
        value={draft.presetKind ?? ''}
        onChange={(event) => {
          const next = presets.find((value) => value.id === event.target.value)
          setDraft(
            next
              ? {
                  ...draft,
                  name: next.name,
                  presetKind: next.id,
                  platform: next.platform,
                  argumentTemplate: next.argumentTemplate,
                  supportedExtensions: [...next.supportedExtensions],
                }
              : { ...draft, presetKind: null },
          )
        }}
      >
        <option value="">Custom profile</option>
        {presets.map((value) => (
          <option key={value.id} value={value.id}>
            {value.name}
          </option>
        ))}
      </select>
      {preset ? <p className="field-help">{preset.note}</p> : null}
      <TextField
        id="emulator-name"
        label="Profile name"
        value={draft.name}
        onChange={(name) => setDraft({ ...draft, name })}
      />
      <TextField
        id="emulator-platform"
        label="Platform ID"
        value={draft.platform}
        onChange={(platform) => setDraft({ ...draft, platform })}
        help="Use a stable value such as playstation-2 or gamecube."
      />
      <TextField
        id="emulator-path"
        label="Emulator executable"
        value={draft.executablePath}
        onChange={(executablePath) => setDraft({ ...draft, executablePath })}
        help="Absolute .exe path. Saving does not launch it."
      />
      <TextField
        id="emulator-arguments"
        label="Argument template"
        value={draft.argumentTemplate}
        onChange={(argumentTemplate) =>
          setDraft({ ...draft, argumentTemplate })
        }
        help={
          'Supported placeholders: {rom}, {rom_directory}, {game_title}. {rom} is required exactly once.'
        }
      />
      <TextField
        id="emulator-working-directory"
        label="Working directory (optional)"
        value={draft.workingDirectory ?? ''}
        onChange={(workingDirectory) =>
          setDraft({ ...draft, workingDirectory: workingDirectory || null })
        }
      />
      <TextField
        id="emulator-extensions"
        label="Supported extensions"
        value={draft.supportedExtensions.join(', ')}
        onChange={(value) =>
          setDraft({ ...draft, supportedExtensions: extensions(value) })
        }
        help="Comma-separated, without dots."
      />
      {(save.isError || remove.isError) && (
        <p className="form-error" role="alert">
          {error(save.error ?? remove.error)}
        </p>
      )}
      <div className="form-actions">
        <button
          className="primary-action"
          disabled={save.isPending || remove.isPending}
        >
          {save.isPending ? 'Saving…' : 'Save profile'}
        </button>
        <button
          className="text-action"
          type="button"
          disabled={save.isPending || remove.isPending}
          onClick={onCancel}
        >
          Cancel
        </button>
        {initial.id && !confirmDelete ? (
          <button
            className="text-action danger"
            type="button"
            onClick={() => setConfirmDelete(true)}
          >
            Delete profile
          </button>
        ) : null}
      </div>
      {confirmDelete ? (
        <div
          className="confirmation"
          role="group"
          aria-label="Confirm profile deletion"
        >
          <p>Delete this profile? Profiles in use cannot be deleted.</p>
          <button
            type="button"
            className="text-action danger"
            disabled={remove.isPending}
            onClick={() => remove.mutate()}
          >
            Confirm delete
          </button>
          <button
            type="button"
            className="text-action"
            onClick={() => setConfirmDelete(false)}
          >
            Keep profile
          </button>
        </div>
      ) : null}
    </form>
  )
}

function SourceList({
  profiles,
  sources,
  onSaved,
}: {
  profiles: EmulatorProfile[]
  sources: RomSource[]
  onSaved: () => Promise<void>
}) {
  const [draft, setDraft] = useState<RomSourceInput | null>(null)
  return (
    <section aria-labelledby="rom-sources-title">
      <h3 id="rom-sources-title" className="settings-tools__label">
        ROM folders
      </h3>
      <p className="field-help">
        Each folder has its own system, file types and default emulator.
      </p>
      {sources.length === 0 ? <p>No ROM directories configured.</p> : null}
      {sources.map((source) => (
        <div className="source-control tool-row" key={source.id}>
          <div>
            <h3>{source.label}</h3>
            <p>
              {source.platform} · {source.status}
              {source.statusMessage ? ` — ${source.statusMessage}` : ''}
            </p>
            <p className="path-value">{source.directoryPath}</p>
          </div>
          <button
            className="text-action"
            type="button"
            onClick={() => setDraft(source)}
          >
            Edit directory
          </button>
        </div>
      ))}
      {draft ? (
        <SourceForm
          initial={draft}
          profiles={profiles}
          onCancel={() => setDraft(null)}
          onSaved={async () => {
            setDraft(null)
            await onSaved()
          }}
        />
      ) : (
        <button
          className="text-action"
          type="button"
          disabled={profiles.length === 0}
          onClick={() => setDraft(emptySource)}
        >
          Add ROM directory
        </button>
      )}
      {profiles.length === 0 ? (
        <p className="field-help">Create an emulator profile first.</p>
      ) : null}
    </section>
  )
}

/** H3: which emulator plays each system, read from the ROM folders already set up. */
function Systems({
  profiles,
  sources,
}: {
  profiles: EmulatorProfile[]
  sources: RomSource[]
}) {
  if (sources.length === 0) return null
  const rows = new Map<string, string>()
  for (const source of sources)
    rows.set(
      source.platform,
      profiles.find((profile) => profile.id === source.emulatorProfileId)
        ?.name ?? 'No emulator',
    )
  return (
    <section aria-labelledby="rom-systems-title">
      <h3 id="rom-systems-title" className="settings-tools__label">
        Systems · which emulator plays what
      </h3>
      <ul className="tool-systems">
        {[...rows].map(([platform, emulator]) => (
          <li key={platform}>
            <span>{platform}</span>
            <span>{emulator}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}

function SourceForm({
  initial,
  profiles,
  onCancel,
  onSaved,
}: {
  initial: RomSourceInput
  profiles: EmulatorProfile[]
  onCancel: () => void
  onSaved: () => Promise<void>
}) {
  const [draft, setDraft] = useState(initial)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const selected = useMemo(
    () => profiles.find((profile) => profile.id === draft.emulatorProfileId),
    [draft.emulatorProfileId, profiles],
  )
  const save = useMutation({
    mutationFn: (source: RomSourceInput) => emulationIpc.saveSource(source),
    onSuccess: onSaved,
  })
  const remove = useMutation({
    mutationFn: () => emulationIpc.deleteSource(initial.id!),
    onSuccess: onSaved,
  })
  return (
    <form
      className="settings-form emulation-form"
      onSubmit={(event) => {
        event.preventDefault()
        save.mutate(draft)
      }}
    >
      <TextField
        id="rom-source-label"
        label="Directory label"
        value={draft.label}
        onChange={(label) => setDraft({ ...draft, label })}
      />
      <TextField
        id="rom-source-path"
        label="ROM directory"
        value={draft.directoryPath}
        onChange={(directoryPath) => setDraft({ ...draft, directoryPath })}
        help="Absolute path. Reparse points are not traversed."
      />
      <label htmlFor="rom-source-profile">Default emulator profile</label>
      <select
        id="rom-source-profile"
        required
        value={draft.emulatorProfileId}
        onChange={(event) => {
          const profile = profiles.find(
            (value) => value.id === event.target.value,
          )
          setDraft({
            ...draft,
            emulatorProfileId: event.target.value,
            platform: profile?.platform ?? draft.platform,
            supportedExtensions: profile
              ? [...profile.supportedExtensions]
              : draft.supportedExtensions,
          })
        }}
      >
        <option value="">Choose a profile</option>
        {profiles.map((profile) => (
          <option key={profile.id} value={profile.id}>
            {profile.name} · {profile.platform}
          </option>
        ))}
      </select>
      <TextField
        id="rom-source-platform"
        label="Platform ID"
        value={draft.platform}
        onChange={(platform) => setDraft({ ...draft, platform })}
      />
      <TextField
        id="rom-source-extensions"
        label="Scanned extensions"
        value={draft.supportedExtensions.join(', ')}
        onChange={(value) =>
          setDraft({ ...draft, supportedExtensions: extensions(value) })
        }
        help={
          selected
            ? `Must be a subset of ${selected.supportedExtensions.join(', ')}.`
            : 'Comma-separated, without dots.'
        }
      />
      <label>
        <input
          type="checkbox"
          checked={draft.recursive}
          onChange={(event) =>
            setDraft({ ...draft, recursive: event.target.checked })
          }
        />{' '}
        Scan nested directories
      </label>
      <label>
        <input
          type="checkbox"
          checked={draft.enabled}
          onChange={(event) =>
            setDraft({ ...draft, enabled: event.target.checked })
          }
        />{' '}
        Source enabled
      </label>
      {(save.isError || remove.isError) && (
        <p className="form-error" role="alert">
          {error(save.error ?? remove.error)}
        </p>
      )}
      <div className="form-actions">
        <button
          className="primary-action"
          disabled={save.isPending || remove.isPending}
        >
          {save.isPending ? 'Saving…' : 'Save directory'}
        </button>
        <button className="text-action" type="button" onClick={onCancel}>
          Cancel
        </button>
        {initial.id && !confirmDelete ? (
          <button
            className="text-action danger"
            type="button"
            onClick={() => setConfirmDelete(true)}
          >
            Delete directory
          </button>
        ) : null}
      </div>
      {confirmDelete ? (
        <div className="confirmation">
          <p>
            Delete this directory configuration? Imported sources must be
            disabled instead so identities and sessions are preserved.
          </p>
          <button
            type="button"
            className="text-action danger"
            onClick={() => remove.mutate()}
          >
            Confirm delete
          </button>
          <button
            type="button"
            className="text-action"
            onClick={() => setConfirmDelete(false)}
          >
            Keep directory
          </button>
        </div>
      ) : null}
    </form>
  )
}

function TextField({
  id,
  label,
  value,
  onChange,
  help,
}: {
  id: string
  label: string
  value: string
  onChange: (value: string) => void
  help?: string
}) {
  return (
    <>
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        required={label !== 'Working directory (optional)'}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        aria-describedby={help ? `${id}-help` : undefined}
      />
      {help ? (
        <p id={`${id}-help`} className="field-help">
          {help}
        </p>
      ) : null}
    </>
  )
}
function extensions(value: string) {
  return value
    .split(',')
    .map((item) => item.trim().replace(/^\./, '').toLowerCase())
    .filter(Boolean)
}
function error(value: unknown) {
  return typeof value === 'string'
    ? value
    : value instanceof Error
      ? value.message
      : 'The emulation setting could not be saved.'
}
function label(value: string) {
  return value.charAt(0).toUpperCase() + value.slice(1).replaceAll('_', ' ')
}
