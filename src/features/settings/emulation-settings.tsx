import {
  useEffect,
  useId,
  useMemo,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Button } from '@/components/feedback/button'
import { ago, useLibraryCounts } from '@/features/shell/shell-data'
import {
  emulationIpc,
  type DetectedEmulator,
  type EmulatorPreset,
  type EmulatorProfile,
  type RomSource,
  type RomFolderSuggestion,
} from '@/lib/emulation-ipc'
import { sourceIpc } from '@/lib/ipc'
import { manualIpc } from '@/lib/manual-ipc'
import { RPCS3_QUERY, rpcs3Ipc } from '@/lib/rpcs3-ipc'
import {
  fileStem,
  folderOf,
  playOptions,
  samePath,
  SYSTEMS,
  systemName,
  systemShort,
  systemsOf,
  type GameSystem,
} from './emulator-systems'
import { ConfirmRemove } from './metadata-settings'
import {
  Chip,
  RowActions,
  SettingRow,
  SettingsSection,
} from './settings-controls'

const KEY = ['settings', 'emulation'] as const
const SOURCE = 'emulation-local'
/**
 * RPCS3's own game list (config\games.yml and installed games), scanned with the ROM folders. The name is
 * the source's id in src-tauri/src/sources/ps3/library.rs (`SOURCE_INSTANCE_ID`); keep the two the same.
 */
const RPCS3_SOURCE = 'rpcs3-local'
const FIRST_SYSTEM = 'playstation-2'

/** An emulator on this PC: found by the search, picked by hand, or already added (Settings redesign). */
interface Emulator {
  executablePath: string
  /** The preset it matches; null for a program the presets don't know. */
  preset: EmulatorPreset | null
  cores: string[]
  profiles: EmulatorProfile[]
}

/** Settings › Emulators: emulators on this PC, ROM folders, and the scan. */
export function EmulationSettings() {
  const client = useQueryClient()
  const [picked, setPicked] = useState<DetectedEmulator[]>([])
  const presets = useQuery({
    queryKey: [...KEY, 'presets'],
    queryFn: emulationIpc.presets,
    staleTime: Infinity,
    retry: false,
  })
  const profiles = useQuery({
    queryKey: [...KEY, 'profiles'],
    queryFn: emulationIpc.profiles,
    retry: false,
  })
  const sources = useQuery({
    queryKey: [...KEY, 'sources'],
    queryFn: emulationIpc.sources,
    retry: false,
  })
  const found = useQuery({
    queryKey: [...KEY, 'found'],
    queryFn: emulationIpc.detect,
    staleTime: 5 * 60_000,
    retry: false,
  })

  const emulators = useMemo(
    () =>
      gather(
        [...(found.data ?? []), ...picked],
        profiles.data ?? [],
        presets.data ?? [],
      ),
    [found.data, picked, profiles.data, presets.data],
  )
  // A profile's program that the search did not find (picked by hand earlier): its cores are read again.
  const missing = emulators.filter(
    (emulator) =>
      emulator.preset?.id === 'retroarch' && emulator.cores.length === 0,
  )
  const identified = useQuery({
    queryKey: [...KEY, 'identify', missing.map((e) => e.executablePath)],
    queryFn: () =>
      Promise.all(
        missing.map((emulator) =>
          emulationIpc.identify(emulator.executablePath).catch(() => null),
        ),
      ),
    enabled: missing.length > 0,
    retry: false,
  })
  const detected = useMemo(
    () => [
      ...(found.data ?? []),
      ...picked,
      ...(identified.data ?? []).filter(
        (item): item is DetectedEmulator => item != null,
      ),
    ],
    [found.data, picked, identified.data],
  )

  const refresh = async () => {
    await Promise.all([
      client.invalidateQueries({ queryKey: KEY }),
      client.invalidateQueries({ queryKey: ['sources'] }),
      client.invalidateQueries({ queryKey: ['library'] }),
    ])
  }

  const rpcs3 = useQuery({
    queryKey: RPCS3_QUERY,
    queryFn: rpcs3Ipc.status,
    retry: false,
  })
  const loading = presets.isPending || profiles.isPending || sources.isPending
  const failed = presets.isError || profiles.isError || sources.isError

  return (
    <>
      <ScanLine
        enabled={!!sources.data?.some((source) => source.enabled)}
        rpcs3={!!rpcs3.data?.found}
      />
      {failed ? (
        <p className="sh-set-error" role="alert">
          Emulator settings could not be loaded.
        </p>
      ) : loading ? (
        <p className="sh-set-note" role="status">
          Loading emulator settings…
        </p>
      ) : (
        <>
          <FoundEmulators
            emulators={gather(
              detected,
              profiles.data ?? [],
              presets.data ?? [],
            )}
            searching={found.isFetching}
            searchFailed={found.isError}
            sources={sources.data ?? []}
            onPicked={(emulator) =>
              setPicked((list) =>
                list.some((item) =>
                  samePath(item.executablePath, emulator.executablePath),
                )
                  ? list
                  : [...list, emulator],
              )
            }
            onChanged={refresh}
          />
          <RomFolders
            sources={sources.data ?? []}
            profiles={profiles.data ?? []}
            presets={presets.data ?? []}
            detected={detected}
            onChanged={refresh}
          />
        </>
      )}
      <p className="sh-set-note">
        Use games you own. SHADOW HUB never downloads emulators, BIOS files or
        games.
      </p>
    </>
  )
}

/** Each program once, with the presets it matches and the profiles already made for it. */
function gather(
  detected: DetectedEmulator[],
  profiles: EmulatorProfile[],
  presets: EmulatorPreset[],
): Emulator[] {
  const list: Emulator[] = []
  const at = (path: string) =>
    list.find((item) => samePath(item.executablePath, path))
  for (const item of detected) {
    const known = at(item.executablePath)
    if (known) {
      if (known.cores.length === 0) known.cores = item.cores
      continue
    }
    list.push({
      executablePath: item.executablePath,
      preset: presets.find((preset) => preset.id === item.presetId) ?? null,
      cores: item.cores,
      profiles: [],
    })
  }
  for (const profile of profiles) {
    let entry = at(profile.executablePath)
    if (!entry) {
      entry = {
        executablePath: profile.executablePath,
        preset:
          presets.find((preset) => preset.id === profile.presetKind) ?? null,
        cores: [],
        profiles: [],
      }
      list.push(entry)
    }
    entry.profiles.push(profile)
  }
  return list
}

function emulatorName(emulator: Emulator) {
  return (
    emulator.preset?.name ??
    emulator.profiles[0]?.name ??
    fileStem(emulator.executablePath)
  )
}

function emulatorSystems(emulator: Emulator) {
  if (emulator.preset?.id === 'retroarch') return 'Many systems'
  const ids = new Set([
    ...(emulator.preset ? systemsOf(emulator.preset.id).map((s) => s.id) : []),
    ...emulator.profiles.map((profile) => profile.platform),
  ])
  return [...ids].map(systemName).join(', ') || 'No system yet'
}

/**
 * "Last scan 2 hours ago · 35 games" and Scan now: the ROM folders and, once RPCS3 is found, RPCS3's own game
 * list. The count is every emulator game, each once.
 */
function ScanLine({ enabled, rpcs3 }: { enabled: boolean; rpcs3: boolean }) {
  const client = useQueryClient()
  const counts = useLibraryCounts()
  const ids = rpcs3 ? [SOURCE, RPCS3_SOURCE] : [SOURCE]
  const ours = (item: { sourceInstanceId: string }) =>
    ids.includes(item.sourceInstanceId)
  const status = useQuery({
    queryKey: ['sources', 'emulation-status'],
    queryFn: sourceIpc.statuses,
    refetchInterval: (query) =>
      query.state.data?.some(
        (item) =>
          ours(item) && (item.state === 'queued' || item.state === 'running'),
      )
        ? 1_000
        : 10_000,
    retry: false,
  })
  const mine = (status.data ?? []).filter(ours)
  const active =
    mine.find((item) => item.state === 'queued' || item.state === 'running') ??
    null
  // The newest finished scan, and any error from the last one of each source.
  const latest = [...mine].sort(
    (a, b) => (b.lastCompletedAt ?? 0) - (a.lastCompletedAt ?? 0),
  )[0]
  const errorMessage = mine.find((item) => item.errorMessage)?.errorMessage
  const scan = useMutation({
    mutationFn: async () => {
      const results = await Promise.allSettled(
        ids.map((id) => sourceIpc.start(id)),
      )
      // Only a failure of every scan is one to show.
      const failed = results.find((result) => result.status === 'rejected')
      if (results.every((result) => result.status === 'rejected') && failed)
        throw (failed as PromiseRejectedResult).reason
    },
    onSuccess: () =>
      client.invalidateQueries({ queryKey: ['sources', 'emulation-status'] }),
  })
  const cancel = useMutation({
    mutationFn: () => sourceIpc.cancel(active?.runId ?? ''),
    onSuccess: () =>
      client.invalidateQueries({ queryKey: ['sources', 'emulation-status'] }),
  })
  const games = counts.data?.emulators
  const can = enabled || rpcs3
  const line = active
    ? 'Scanning your emulator games…'
    : latest?.lastCompletedAt
      ? `Last scan ${ago(latest.lastCompletedAt)}${games != null ? ` · ${games.toLocaleString()} ${games === 1 ? 'game' : 'games'}` : ''}`
      : can
        ? 'Not scanned yet'
        : 'Add a ROM folder to scan it'
  return (
    <div className="sh-set-scanline">
      <span role="status">{line}</span>
      {errorMessage && !active ? (
        <span className="sh-set-error">{errorMessage}</span>
      ) : null}
      {scan.isError || cancel.isError ? (
        <span className="sh-set-error" role="alert">
          {message(scan.error ?? cancel.error, 'The scan could not start.')}
        </span>
      ) : null}
      {active ? (
        <Button
          variant="ghost"
          disabled={cancel.isPending || active.cancellationRequested}
          onClick={() => cancel.mutate()}
        >
          {active.cancellationRequested ? 'Cancelling…' : 'Cancel scan'}
        </Button>
      ) : (
        <Button
          variant="secondary"
          disabled={!can}
          busy={scan.isPending}
          busyLabel="Starting…"
          onClick={() => scan.mutate()}
        >
          Scan now
        </Button>
      )}
    </div>
  )
}

function FoundEmulators({
  emulators,
  searching,
  searchFailed,
  sources,
  onPicked,
  onChanged,
}: {
  emulators: Emulator[]
  searching: boolean
  searchFailed: boolean
  sources: RomSource[]
  onPicked: (emulator: DetectedEmulator) => void
  onChanged: () => Promise<void>
}) {
  const [editing, setEditing] = useState<string | null>(null)
  const [custom, setCustom] = useState<string | null>(null)
  const [pickError, setPickError] = useState('')
  const pick = useMutation({
    mutationFn: async () => {
      const path = await emulationIpc.pickProgram()
      if (!path) return null
      return { path, known: await emulationIpc.identify(path) }
    },
    onSuccess: (result) => {
      setPickError('')
      if (!result) return
      if (result.known) onPicked(result.known)
      else setCustom(result.path)
    },
    onError: (error) =>
      setPickError(message(error, 'The program could not be checked.')),
  })
  return (
    <SettingsSection title="Found on this PC">
      {emulators.length === 0 ? (
        <SettingRow
          title={searching ? 'Looking for emulators…' : 'No emulators found'}
          description={
            searchFailed
              ? 'The search could not finish. Choose the emulator’s program below.'
              : searching
                ? 'Checking the usual install places and your drives.'
                : 'SHADOW HUB looked in the usual install places and on every drive. Choose the program below if yours is somewhere else.'
          }
        />
      ) : null}
      {emulators.map((emulator) => (
        <EmulatorRow
          key={emulator.executablePath}
          emulator={emulator}
          sources={sources}
          editing={editing === emulator.executablePath}
          onEdit={(on) => setEditing(on ? emulator.executablePath : null)}
          onChanged={onChanged}
        />
      ))}
      <SettingRow
        title="Not listed?"
        description="Choose the emulator’s program (.exe) on this PC, in any folder or on any drive."
        extra={
          custom ? (
            <CustomEmulatorForm
              path={custom}
              onCancel={() => setCustom(null)}
              onSaved={async () => {
                setCustom(null)
                await onChanged()
              }}
            />
          ) : pickError ? (
            <p className="sh-set-error" role="alert">
              {pickError}
            </p>
          ) : undefined
        }
      >
        <Button
          variant="secondary"
          busy={pick.isPending}
          busyLabel="Checking…"
          onClick={() => pick.mutate()}
        >
          Add another emulator…
        </Button>
      </SettingRow>
    </SettingsSection>
  )
}

function EmulatorRow({
  emulator,
  sources,
  editing,
  onEdit,
  onChanged,
}: {
  emulator: Emulator
  sources: RomSource[]
  editing: boolean
  onEdit: (on: boolean) => void
  onChanged: () => Promise<void>
}) {
  const added = emulator.profiles.length > 0
  const preset = emulator.preset
  const plays: { system: GameSystem; core: string | null }[] =
    preset?.id === 'retroarch'
      ? SYSTEMS.flatMap((system) => {
          const core = system.cores.find((item) =>
            emulator.cores.includes(item),
          )
          return core ? [{ system, core }] : []
        })
      : preset
        ? systemsOf(preset.id).map((system) => ({ system, core: null }))
        : []
  const add = useMutation({
    mutationFn: async () => {
      for (const { system } of plays) {
        const option = playOptions(
          system,
          system.id,
          [
            {
              presetId: preset!.id,
              executablePath: emulator.executablePath,
              cores: emulator.cores,
            },
          ],
          emulator.profiles,
          [preset!],
        )[0]
        if (option?.create) await emulationIpc.saveProfile(option.create)
      }
    },
    onSuccess: onChanged,
  })
  const canAdd = plays.length > 0
  return (
    <SettingRow
      icon={<span>{emulatorName(emulator).slice(0, 2)}</span>}
      title={emulatorName(emulator)}
      description={
        <>
          {emulatorSystems(emulator)} ·{' '}
          <span className="sh-set-path-inline">
            {folderOf(emulator.executablePath)}
          </span>
          {preset?.id === 'retroarch' && !added && !canAdd ? (
            <span className="sh-set-keyline">
              No cores in its cores folder yet. Install cores in RetroArch
              first.
            </span>
          ) : null}
          {emulator.profiles.some((p) => p.status !== 'available') ? (
            <span className="sh-set-keyline sh-set-warnline">
              {emulator.profiles.find((p) => p.status !== 'available')
                ?.statusMessage ?? 'The program can’t be found.'}
            </span>
          ) : null}
        </>
      }
      extra={
        editing ? (
          <EmulatorEditor
            emulator={emulator}
            sources={sources}
            onClose={() => onEdit(false)}
            onChanged={onChanged}
          />
        ) : add.isError ? (
          <p className="sh-set-error" role="alert">
            {message(add.error, 'The emulator could not be added.')}
          </p>
        ) : undefined
      }
    >
      <RowActions>
        {added ? <Chip tone="ok">Added</Chip> : <Chip tone="info">Found</Chip>}
        {added ? (
          !editing ? (
            <Button variant="secondary" onClick={() => onEdit(true)}>
              Edit
            </Button>
          ) : null
        ) : (
          <Button
            variant="primary"
            disabled={!canAdd}
            busy={add.isPending}
            busyLabel="Adding…"
            onClick={() => add.mutate()}
          >
            Add
          </Button>
        )}
      </RowActions>
    </SettingRow>
  )
}

/** Edit an added emulator: its program, its launch options per system, or remove it. */
function EmulatorEditor({
  emulator,
  sources,
  onClose,
  onChanged,
}: {
  emulator: Emulator
  sources: RomSource[]
  onClose: () => void
  onChanged: () => Promise<void>
}) {
  const [removing, setRemoving] = useState(false)
  const inUse = sources.filter((source) =>
    emulator.profiles.some((p) => p.id === source.emulatorProfileId),
  )
  const change = useMutation({
    mutationFn: async () => {
      const path = await emulationIpc.pickProgram()
      if (!path) return
      for (const profile of emulator.profiles)
        await emulationIpc.saveProfile({ ...profile, executablePath: path })
    },
    onSuccess: onChanged,
  })
  const remove = useMutation({
    mutationFn: async () => {
      for (const profile of emulator.profiles)
        await emulationIpc.deleteProfile(profile.id)
    },
    onSuccess: async () => {
      onClose()
      await onChanged()
    },
  })
  if (removing)
    return (
      <ConfirmRemove
        text={
          inUse.length > 0
            ? `Remove ${emulatorName(emulator)}? ${inUse.length === 1 ? 'A ROM folder plays' : `${inUse.length} ROM folders play`} with it: change or remove ${inUse.length === 1 ? 'that folder' : 'those folders'} first.`
            : `Remove ${emulatorName(emulator)} from SHADOW HUB? The emulator stays installed.`
        }
        busy={remove.isPending}
        error={
          remove.isError
            ? message(remove.error, 'The emulator could not be removed.')
            : null
        }
        onConfirm={() => remove.mutate()}
        onCancel={() => setRemoving(false)}
      />
    )
  return (
    <div className="sh-set-form">
      <div className="sh-set-row__desc">
        Program:{' '}
        <span className="sh-set-path-inline">{emulator.executablePath}</span>
      </div>
      {emulator.profiles.map((profile) => (
        <LaunchOptions
          key={profile.id}
          profile={profile}
          onChanged={onChanged}
        />
      ))}
      <div className="sh-set-form__foot">
        <Button
          variant="secondary"
          busy={change.isPending}
          busyLabel="Saving…"
          onClick={() => change.mutate()}
        >
          Change program…
        </Button>
        <Button variant="ghost" onClick={() => setRemoving(true)}>
          Remove
        </Button>
        <Button variant="ghost" onClick={onClose}>
          Done
        </Button>
      </div>
      {change.isError ? (
        <p className="sh-set-error" role="alert">
          {message(change.error, 'The program could not be changed.')}
        </p>
      ) : null}
    </div>
  )
}

/** One system's launch options (advanced: most people never change them). */
function LaunchOptions({
  profile,
  onChanged,
}: {
  profile: EmulatorProfile
  onChanged: () => Promise<void>
}) {
  const id = useId()
  const [value, setValue] = useState(profile.argumentTemplate)
  const save = useMutation({
    mutationFn: () =>
      emulationIpc.saveProfile({ ...profile, argumentTemplate: value }),
    onSuccess: onChanged,
  })
  return (
    <div className="sh-field">
      <label htmlFor={id}>
        {systemName(profile.platform)} · launch options ({'{rom}'} is the game
        file)
      </label>
      <div className="sh-set-inline">
        <input
          id={id}
          className="sh-input"
          spellCheck={false}
          value={value}
          onChange={(event) => {
            setValue(event.target.value)
            save.reset()
          }}
        />
        <Button
          variant="secondary"
          disabled={value === profile.argumentTemplate || !value.trim()}
          busy={save.isPending}
          busyLabel="Saving…"
          onClick={() => save.mutate()}
        >
          Save
        </Button>
      </div>
      {save.isError ? (
        <p className="sh-set-error" role="alert">
          {message(save.error, 'The launch options could not be saved.')}
        </p>
      ) : null}
    </div>
  )
}

/** A program the presets don't know: its name, the system it plays and how to start a game with it. */
function CustomEmulatorForm({
  path,
  onCancel,
  onSaved,
}: {
  path: string
  onCancel: () => void
  onSaved: () => Promise<void>
}) {
  const id = useId()
  const [name, setName] = useState(fileStem(path))
  const [system, setSystem] = useState(FIRST_SYSTEM)
  const [args, setArgs] = useState('"{rom}"')
  const extensions =
    SYSTEMS.find((item) => item.id === system)?.extensions ?? []
  const save = useMutation({
    mutationFn: () =>
      emulationIpc.saveProfile({
        id: null,
        name: name.trim(),
        presetKind: null,
        platform: system,
        executablePath: path,
        argumentTemplate: args,
        workingDirectory: null,
        supportedExtensions: extensions,
      }),
    onSuccess: onSaved,
  })
  const submit = (event: FormEvent) => {
    event.preventDefault()
    save.mutate()
  }
  return (
    <form className="sh-set-form" onSubmit={submit}>
      <p className="sh-set-row__desc">
        SHADOW HUB doesn’t know this program yet:{' '}
        <span className="sh-set-path-inline">{path}</span>
      </p>
      <div className="sh-set-fields">
        <div className="sh-field">
          <label htmlFor={`${id}-name`}>Name</label>
          <input
            id={`${id}-name`}
            className="sh-input"
            value={name}
            maxLength={128}
            onChange={(event) => setName(event.target.value)}
          />
        </div>
        <div className="sh-field">
          <label htmlFor={`${id}-system`}>System</label>
          <select
            id={`${id}-system`}
            className="sh-input"
            value={system}
            onChange={(event) => setSystem(event.target.value)}
          >
            {SYSTEMS.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </div>
        <div className="sh-field">
          <label htmlFor={`${id}-args`}>
            Launch options ({'{rom}'} is the game file)
          </label>
          <input
            id={`${id}-args`}
            className="sh-input"
            spellCheck={false}
            value={args}
            onChange={(event) => setArgs(event.target.value)}
          />
        </div>
      </div>
      <div className="sh-set-form__foot">
        <Button
          type="submit"
          variant="primary"
          disabled={!name.trim() || !args.trim()}
          busy={save.isPending}
          busyLabel="Adding…"
        >
          Add emulator
        </Button>
        <Button variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
      {save.isError ? (
        <p className="sh-set-error" role="alert">
          {message(save.error, 'The emulator could not be added.')}
        </p>
      ) : null}
    </form>
  )
}

function RomFolders({
  sources,
  profiles,
  presets,
  detected,
  onChanged,
}: {
  sources: RomSource[]
  profiles: EmulatorProfile[]
  presets: EmulatorPreset[]
  detected: DetectedEmulator[]
  onChanged: () => Promise<void>
}) {
  const [editing, setEditing] = useState<string | null>(null)
  const [notNow, setNotNow] = useState<string[]>([])
  const props = { profiles, presets, detected }
  // Folders the emulators already list in their own settings: shown to confirm, never added by themselves.
  const suggested = useQuery({
    queryKey: [...KEY, 'suggestions'],
    queryFn: emulationIpc.romSuggestions,
    staleTime: 5 * 60_000,
    retry: false,
  })
  const suggestions = (suggested.data ?? []).filter(
    (item) =>
      !sources.some((source) => samePath(source.directoryPath, item.path)) &&
      !notNow.some((path) => samePath(path, item.path)),
  )
  return (
    <SettingsSection title="ROM folders">
      {sources.length === 0 && editing !== 'new' ? (
        <SettingRow
          title="No ROM folders yet"
          description="Add the folder where you keep your games for one system."
        />
      ) : null}
      {sources.map((source) => (
        <RomFolderRow
          key={source.id}
          source={source}
          profile={profiles.find((p) => p.id === source.emulatorProfileId)}
          editing={editing === source.id}
          onEdit={(on) => setEditing(on ? source.id : null)}
          form={
            <RomFolderForm
              initial={source}
              {...props}
              onCancel={() => setEditing(null)}
              onSaved={async () => {
                setEditing(null)
                await onChanged()
              }}
            />
          }
        />
      ))}
      {suggestions.map((item) => {
        const key = `suggest:${item.path}`
        const emulator =
          presets.find((preset) => preset.id === item.presetId)?.name ??
          item.presetId
        return (
          <SettingRow
            key={key}
            title={`Suggested from ${emulator}’s settings`}
            description={
              <>
                <span className="sh-set-path-inline">{item.path}</span>
                {item.systemId ? ` · ${systemName(item.systemId)}` : ''}
              </>
            }
            extra={
              editing === key ? (
                <RomFolderForm
                  initial={null}
                  suggested={item}
                  {...props}
                  onCancel={() => setEditing(null)}
                  onSaved={async () => {
                    setEditing(null)
                    await onChanged()
                  }}
                />
              ) : undefined
            }
          >
            {editing !== key ? (
              <RowActions>
                <Chip tone="info">Suggested</Chip>
                <Button variant="secondary" onClick={() => setEditing(key)}>
                  Review and add…
                </Button>
                <Button
                  variant="ghost"
                  onClick={() => setNotNow((list) => [...list, item.path])}
                >
                  Not now
                </Button>
              </RowActions>
            ) : null}
          </SettingRow>
        )
      })}
      <SettingRow
        title="Add a ROM folder"
        description="One folder per system. Games are added at the next scan."
        extra={
          editing === 'new' ? (
            <RomFolderForm
              initial={null}
              {...props}
              onCancel={() => setEditing(null)}
              onSaved={async () => {
                setEditing(null)
                await onChanged()
              }}
            />
          ) : undefined
        }
      >
        {editing !== 'new' ? (
          <Button variant="secondary" onClick={() => setEditing('new')}>
            Add a ROM folder…
          </Button>
        ) : null}
      </SettingRow>
    </SettingsSection>
  )
}

function RomFolderRow({
  source,
  profile,
  editing,
  onEdit,
  form,
}: {
  source: RomSource
  profile: EmulatorProfile | undefined
  editing: boolean
  onEdit: (on: boolean) => void
  form: ReactNode
}) {
  const count = useQuery({
    queryKey: [
      ...KEY,
      'count',
      source.directoryPath,
      source.supportedExtensions,
      source.recursive,
    ],
    queryFn: () =>
      emulationIpc.countGames(
        source.directoryPath,
        source.supportedExtensions,
        source.recursive,
        source.platform,
      ),
    staleTime: 60_000,
    retry: false,
  })
  const games =
    count.data != null
      ? ` · ${count.data.toLocaleString()} ${count.data === 1 ? 'game' : 'games'}`
      : ''
  return (
    <SettingRow
      icon={<span>{systemShort(source.platform)}</span>}
      title={systemName(source.platform)}
      description={
        <>
          <span className="sh-set-path-inline">{source.directoryPath}</span> ·
          plays with {profile?.name ?? 'no emulator'}
          {games}
          {source.status !== 'available' ? (
            <span className="sh-set-keyline sh-set-warnline">
              {source.status === 'disabled'
                ? 'Turned off: not scanned.'
                : (source.statusMessage ?? 'This folder can’t be found.')}
            </span>
          ) : count.isError ? (
            <span className="sh-set-keyline sh-set-warnline">
              {message(count.error, 'This folder can’t be read completely.')}
            </span>
          ) : null}
        </>
      }
      extra={editing ? form : undefined}
    >
      {!editing ? (
        <Button variant="secondary" onClick={() => onEdit(true)}>
          Edit
        </Button>
      ) : null}
    </SettingRow>
  )
}

/** Add or change a ROM folder: folder, system, how to play it, file types, and a dry-run count. */
function RomFolderForm({
  initial,
  suggested,
  profiles,
  presets,
  detected,
  onCancel,
  onSaved,
}: {
  initial: RomSource | null
  /** A folder from an emulator's own settings: fills the form, still saved only by the person. */
  suggested?: RomFolderSuggestion
  profiles: EmulatorProfile[]
  presets: EmulatorPreset[]
  detected: DetectedEmulator[]
  onCancel: () => void
  onSaved: () => Promise<void>
}) {
  const id = useId()
  const [folder, setFolder] = useState(
    initial?.directoryPath ?? suggested?.path ?? '',
  )
  const [systemId, setSystemId] = useState(
    initial?.platform ??
      suggested?.systemId ??
      (suggested ? systemsOf(suggested.presetId)[0]?.id : undefined) ??
      FIRST_SYSTEM,
  )
  const system = SYSTEMS.find((item) => item.id === systemId)
  const options = useMemo(
    () => playOptions(system, systemId, detected, profiles, presets),
    [system, systemId, detected, profiles, presets],
  )
  const [play, setPlay] = useState(
    initial
      ? `profile:${initial.emulatorProfileId}`
      : suggested
        ? `${suggested.presetId}:${suggested.executablePath}`
        : '',
  )
  const chosen =
    options.find((option) => option.key === play) ??
    options.find(
      (option) =>
        option.profileId != null &&
        option.profileId === initial?.emulatorProfileId &&
        play === `profile:${initial.emulatorProfileId}`,
    ) ??
    options[0]
  const allTypes = useMemo(
    () => [
      ...new Set([
        ...(system?.extensions ?? []),
        ...(initial?.platform === systemId ? initial.supportedExtensions : []),
      ]),
    ],
    [system, systemId, initial],
  )
  const [types, setTypes] = useState<string[]>(
    initial?.supportedExtensions ?? system?.extensions ?? [],
  )
  const [removing, setRemoving] = useState(false)

  // A new system starts with its own file types (a saved folder keeps its own).
  const chooseSystem = (next: string) => {
    setSystemId(next)
    setPlay('')
    setTypes(
      initial?.platform === next
        ? initial.supportedExtensions
        : (SYSTEMS.find((item) => item.id === next)?.extensions ?? []),
    )
  }

  const recursive = initial?.recursive ?? true
  const [debounced, setDebounced] = useState({ folder, types })
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced({ folder, types }), 300)
    return () => window.clearTimeout(timer)
  }, [folder, types])
  const count = useQuery({
    queryKey: [
      ...KEY,
      'count',
      debounced.folder,
      debounced.types,
      recursive,
      systemId,
    ],
    queryFn: () =>
      emulationIpc.countGames(
        debounced.folder,
        debounced.types,
        recursive,
        systemId,
      ),
    enabled: !!debounced.folder && debounced.types.length > 0,
    retry: false,
  })

  const browse = useMutation({
    mutationFn: () => manualIpc.pickFolder('Choose the ROM folder'),
    onSuccess: (path) => {
      if (path) setFolder(path)
    },
  })
  const save = useMutation({
    mutationFn: async () => {
      if (!chosen) throw new Error('none')
      const profileId =
        chosen.profileId ?? (await emulationIpc.saveProfile(chosen.create!)).id
      await emulationIpc.saveSource({
        id: initial?.id ?? null,
        label: system?.name ?? systemId,
        directoryPath: folder,
        platform: systemId,
        emulatorProfileId: profileId,
        supportedExtensions: types,
        recursive,
        enabled: initial?.enabled ?? true,
      })
    },
    onSuccess: onSaved,
  })
  const remove = useMutation({
    mutationFn: () => emulationIpc.deleteSource(initial!.id),
    onSuccess: onSaved,
  })

  if (removing && initial)
    return (
      <ConfirmRemove
        text="Remove this ROM folder? Its games leave the library at the next scan. The files in the folder stay where they are."
        busy={remove.isPending}
        error={
          remove.isError
            ? message(remove.error, 'The folder could not be removed.')
            : null
        }
        onConfirm={() => remove.mutate()}
        onCancel={() => setRemoving(false)}
      />
    )

  const submit = (event: FormEvent) => {
    event.preventDefault()
    save.mutate()
  }
  return (
    <form className="sh-set-form" onSubmit={submit}>
      <div className="sh-set-fields">
        <div className="sh-field">
          <span id={`${id}-folder`}>Folder</span>
          <div className="sh-set-inline" aria-labelledby={`${id}-folder`}>
            <span className="sh-set-path-inline sh-set-pathbox">
              {folder || 'No folder chosen'}
            </span>
            <Button
              variant="secondary"
              busy={browse.isPending}
              onClick={() => browse.mutate()}
            >
              Browse…
            </Button>
          </div>
        </div>
        <div className="sh-field">
          <label htmlFor={`${id}-system`}>System</label>
          <select
            id={`${id}-system`}
            className="sh-input"
            value={systemId}
            onChange={(event) => chooseSystem(event.target.value)}
          >
            {SYSTEMS.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
            {!system ? <option value={systemId}>{systemId}</option> : null}
          </select>
        </div>
        <div className="sh-field">
          <label htmlFor={`${id}-play`}>Play with</label>
          <select
            id={`${id}-play`}
            className="sh-input"
            value={chosen?.key ?? ''}
            disabled={options.length === 0}
            onChange={(event) => setPlay(event.target.value)}
          >
            {options.length === 0 ? (
              <option value="">No emulator for this system</option>
            ) : null}
            {options.map((option) => (
              <option key={option.key} value={option.key}>
                {option.label}
              </option>
            ))}
          </select>
        </div>
      </div>
      {systemId === 'playstation-3' ? (
        <p className="sh-set-note">
          PS3 games are folders: each game folder with a PARAM.SFO is one game,
          started through its EBOOT.BIN.
        </p>
      ) : (
        <div className="sh-field">
          <span>File types</span>
          <div
            className="sh-set-typechips"
            role="group"
            aria-label="File types"
          >
            {allTypes.map((type) => {
              const on = types.includes(type)
              return (
                <button
                  key={type}
                  type="button"
                  className={`sh-set-chip sh-set-typechip${on ? ' sh-set-chip--accent' : ''}`}
                  aria-pressed={on}
                  onClick={() =>
                    setTypes((list) =>
                      on
                        ? list.filter((item) => item !== type)
                        : [...list, type],
                    )
                  }
                >
                  .{type}
                </button>
              )
            })}
          </div>
        </div>
      )}
      {options.length === 0 ? (
        <p className="sh-set-note">
          No emulator on this PC plays {system?.name ?? systemId} yet. Add one
          above{system?.cores.length ? ', or a RetroArch core for it' : ''}.
        </p>
      ) : null}
      <p className="sh-set-note" role="status">
        {!folder || types.length === 0
          ? 'Choose a folder and file types to see how many games it has.'
          : count.isFetching
            ? 'Counting games…'
            : count.isError
              ? message(count.error, 'This folder can’t be read completely.')
              : count.data != null
                ? `Found ${count.data.toLocaleString()} ${count.data === 1 ? 'game' : 'games'} in this folder`
                : ''}
      </p>
      <div className="sh-set-form__foot">
        <Button
          type="submit"
          variant="primary"
          disabled={!folder || types.length === 0 || !chosen}
          busy={save.isPending}
          busyLabel="Saving…"
        >
          {initial ? 'Save folder' : 'Add folder'}
        </Button>
        <Button variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        {initial ? (
          <Button variant="ghost" onClick={() => setRemoving(true)}>
            Remove folder
          </Button>
        ) : null}
      </div>
      {save.isError || browse.isError ? (
        <p className="sh-set-error" role="alert">
          {message(
            save.error ?? browse.error,
            'The folder could not be saved.',
          )}
        </p>
      ) : null}
    </form>
  )
}

function message(error: unknown, fallback: string) {
  return typeof error === 'string' && error.length > 0 ? error : fallback
}
