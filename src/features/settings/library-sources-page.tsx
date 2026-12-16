import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Button } from '@/components/feedback/button'
import { ModalDialog } from '@/components/feedback/modal-dialog'
import { useAppearance } from '@/features/appearance/appearance-context'
import {
  useScanStatuses,
  useSourceDescriptors,
} from '@/features/library/library-data'
import { ago, useLibraryCounts } from '@/features/shell/shell-data'
import { appearanceIpc } from '@/lib/appearance-ipc'
import {
  sourceIpc,
  type SourceDescriptor,
  type SourceScanStatus,
} from '@/lib/ipc'
import { manualIpc } from '@/lib/manual-ipc'
import {
  LaterUpdate,
  SettingRow,
  SettingsSection,
  Toggle,
} from './settings-controls'
import { SteamAccountRow } from './steam-account-row'
import { SteamCredentials } from './steam-credentials'

/**
 * Library sources that are not stores: game folders (below), games added by you, and emulated games
 * (Settings › Emulators).
 */
const NOT_STORES = new Set(['folder', 'manual', 'emulation'])

function scannable(source: SourceDescriptor) {
  return (
    source.libraryScan &&
    (source.availability === 'available' || source.availability === 'degraded')
  )
}

function busy(status: SourceScanStatus | undefined) {
  return status?.state === 'queued' || status?.state === 'running'
}

function broken(status: SourceScanStatus | undefined) {
  return status?.state === 'failed' || status?.state === 'interrupted'
}

/** Library & sources (Batch E3): every store on its own row, game folders, scanning. */
export function LibrarySourcesPage() {
  const queryClient = useQueryClient()
  const descriptors = useSourceDescriptors()
  const statuses = useScanStatuses()
  const counts = useLibraryCounts()
  const sources = descriptors.data ?? []
  const stores = sources.filter(
    (source) => !NOT_STORES.has(source.sourceTypeId),
  )
  const folders = sources.find((source) => source.sourceTypeId === 'folder')
  const status = (id: string) =>
    statuses.data?.find((entry) => entry.sourceInstanceId === id)
  const count = (id: string) =>
    counts.data?.sources.find((entry) => entry.sourceInstanceId === id)
      ?.count ?? 0
  const refresh = () =>
    void queryClient.invalidateQueries({ queryKey: ['sources'] })
  const start = useMutation({
    mutationFn: (ids: string[]) =>
      Promise.allSettled(ids.map((id) => sourceIpc.start(id))),
    onSettled: refresh,
  })
  const cancel = useMutation({
    mutationFn: (runId: string) => sourceIpc.cancel(runId),
    onSettled: refresh,
  })
  const [details, setDetails] = useState<SourceDescriptor | null>(null)
  const [steamKey, setSteamKey] = useState(false)

  if (descriptors.isPending)
    return (
      <p className="sh-set-note" role="status">
        Checking your stores…
      </p>
    )
  if (descriptors.isError)
    return (
      <p className="sh-set-error" role="alert">
        Your stores could not be read. Close Settings and open it again.
      </p>
    )

  return (
    <>
      <SettingsSection title="Stores on this PC">
        {stores.map((source) => (
          <StoreRow
            key={source.sourceInstanceId}
            source={source}
            status={status(source.sourceInstanceId)}
            games={count(source.sourceInstanceId)}
            starting={start.isPending}
            onScan={() => start.mutate([source.sourceInstanceId])}
            onCancel={(runId) => cancel.mutate(runId)}
            onDetails={() => setDetails(source)}
            onSteamKey={
              source.sourceTypeId === 'steam'
                ? () => setSteamKey(true)
                : undefined
            }
          />
        ))}
        {stores.some((source) => source.sourceTypeId === 'steam') ? (
          <SteamAccountRow />
        ) : null}
      </SettingsSection>

      {folders ? (
        <GameFolders
          source={folders}
          status={status(folders.sourceInstanceId)}
          games={count(folders.sourceInstanceId)}
          onScanAll={() =>
            start.mutate(
              sources
                .filter(scannable)
                .map((source) => source.sourceInstanceId),
            )
          }
          scanning={start.isPending}
          onScanFolders={() => start.mutate([folders.sourceInstanceId])}
        />
      ) : null}

      <SettingsSection title="Scanning">
        <SettingRow
          title="Scan when SHADOW HUB starts"
          description="Finds new installs and removals. Runs quietly in the background."
        >
          <LaterUpdate />
        </SettingRow>
        <ShowUninstalled />
      </SettingsSection>

      {details ? (
        <ModalDialog
          open
          title={`${details.displayName}: couldn’t read the library`}
          description={
            status(details.sourceInstanceId)?.errorMessage ??
            details.availabilityMessage ??
            'The store did not answer. Its games from the last scan stay in your library.'
          }
          onCancel={() => setDetails(null)}
          actions={
            <>
              <Button variant="ghost" onClick={() => setDetails(null)}>
                Close
              </Button>
              <Button
                variant="primary"
                onClick={() => {
                  start.mutate([details.sourceInstanceId])
                  setDetails(null)
                }}
              >
                Retry
              </Button>
            </>
          }
        />
      ) : null}
      {steamKey ? (
        <ModalDialog
          open
          layout="wide"
          title="Steam: Web API key"
          description="Optional. With it, Steam games you own but haven't installed show in your library."
          onCancel={() => setSteamKey(false)}
          actions={
            <Button variant="ghost" onClick={() => setSteamKey(false)}>
              Close
            </Button>
          }
        >
          <SteamCredentials />
        </ModalDialog>
      ) : null}
    </>
  )
}

function StoreRow({
  source,
  status,
  games,
  starting,
  onScan,
  onCancel,
  onDetails,
  onSteamKey,
}: {
  source: SourceDescriptor
  status: SourceScanStatus | undefined
  games: number
  starting: boolean
  onScan: () => void
  onCancel: (runId: string) => void
  onDetails: () => void
  onSteamKey?: () => void
}) {
  const plural = `${games.toLocaleString()} ${games === 1 ? 'game' : 'games'}`
  const scanned = status?.lastCompletedAt
    ? ` · scanned ${ago(status.lastCompletedAt)}`
    : ''
  let dot: 'saves' | 'problems' | 'muted' = 'saves'
  let line: string
  let actions
  if (busy(status)) {
    line = `Scanning… · ${plural}`
    actions = (
      <Button
        variant="secondary"
        disabled={status?.cancellationRequested}
        onClick={() => status && onCancel(status.runId)}
      >
        {status?.cancellationRequested ? 'Stopping…' : 'Stop'}
      </Button>
    )
  } else if (source.availability === 'unavailable') {
    dot = 'muted'
    line = 'Not installed on this PC · install it to add its games here'
    actions = null
  } else if (broken(status)) {
    dot = 'problems'
    line = `Couldn’t read the library · showing ${plural} from the last scan${status?.lastCompletedAt ? `, ${ago(status.lastCompletedAt)}` : ''}`
    actions = (
      <>
        <Button variant="secondary" onClick={onDetails}>
          Details
        </Button>
        <Button variant="secondary" disabled={starting} onClick={onScan}>
          Retry
        </Button>
      </>
    )
  } else if (source.availability === 'requiresConfiguration') {
    dot = 'muted'
    line =
      source.availabilityMessage ?? 'Needs setting up before it can be read'
    actions = null
  } else {
    line = `Connected · ${plural}${scanned}`
    actions = (
      <Button
        variant="secondary"
        disabled={starting || !scannable(source)}
        onClick={onScan}
      >
        Rescan
      </Button>
    )
  }
  return (
    <SettingRow
      title={source.displayName}
      description={
        <span className="sh-set-state">
          <span
            className={`sh-set-dot sh-set-dot--${dot}`}
            aria-hidden="true"
          />
          {line}
        </span>
      }
    >
      <span className="sh-set-buttons">
        {onSteamKey ? (
          <Button variant="ghost" onClick={onSteamKey}>
            Web API key…
          </Button>
        ) : null}
        {actions}
      </span>
    </SettingRow>
  )
}

function GameFolders({
  source,
  status,
  games,
  scanning,
  onScanAll,
  onScanFolders,
}: {
  source: SourceDescriptor
  status: SourceScanStatus | undefined
  games: number
  scanning: boolean
  onScanAll: () => void
  onScanFolders: () => void
}) {
  const queryClient = useQueryClient()
  const key = ['sources', 'paths', source.sourceInstanceId]
  const paths = useQuery({
    queryKey: key,
    queryFn: () => sourceIpc.paths(source.sourceInstanceId),
    retry: false,
  })
  const [removing, setRemoving] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const save = useMutation({
    mutationFn: (next: string[]) =>
      sourceIpc.savePaths(source.sourceInstanceId, next),
    onSuccess: (_, next) => {
      queryClient.setQueryData(key, next)
      setError(null)
      onScanFolders()
    },
    onError: (cause) =>
      setError(
        typeof cause === 'string'
          ? cause
          : 'The game folders could not be saved.',
      ),
  })
  const list = paths.data ?? []
  const add = async () => {
    const chosen = await manualIpc
      .pickFolder('Choose a folder with games')
      .catch(() => null)
    if (!chosen) return
    if (list.some((path) => path.toLowerCase() === chosen.toLowerCase())) {
      setError('That folder is already in the list.')
      return
    }
    save.mutate([...list, chosen])
  }
  return (
    <SettingsSection title="Game folders" plain>
      {list.length ? (
        <div className="sh-set-grp">
          {list.map((path) => (
            <SettingRow
              key={path}
              title={<span className="sh-set-path">{path}</span>}
              description="Checked on every scan"
            >
              <Button variant="secondary" onClick={() => setRemoving(path)}>
                Remove
              </Button>
            </SettingRow>
          ))}
        </div>
      ) : (
        <p className="sh-set-note">
          No game folders yet. Add one that holds games no store knows about.
        </p>
      )}
      {list.length ? (
        <p className="sh-set-note">
          {`${games.toLocaleString()} ${games === 1 ? 'game' : 'games'} found in these folders`}
          {busy(status) ? ' · scanning…' : ''}
        </p>
      ) : null}
      {error ? (
        <p className="sh-set-error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="sh-set-actions">
        <Button
          variant="primary"
          busy={save.isPending}
          busyLabel="Adding…"
          onClick={() => void add()}
        >
          Add a game folder
        </Button>
        <Button variant="secondary" disabled={scanning} onClick={onScanAll}>
          Scan everything now
        </Button>
      </div>
      {removing ? (
        <ModalDialog
          open
          title={`Remove ${removing} from SHADOW HUB?`}
          description="SHADOW HUB stops looking in it. The files in the folder stay."
          onCancel={() => setRemoving(null)}
          actions={
            <>
              <Button
                variant="ghost"
                data-safe-choice
                onClick={() => setRemoving(null)}
              >
                Cancel
              </Button>
              <Button
                variant="danger"
                onClick={() => {
                  save.mutate(list.filter((path) => path !== removing))
                  setRemoving(null)
                }}
              >
                Remove
              </Button>
            </>
          }
        />
      ) : null}
    </SettingsSection>
  )
}

/** Show uninstalled games = the Library's Installed toggle off (per PC). */
function ShowUninstalled() {
  const { appearance, replace } = useAppearance()
  const save = useMutation({
    mutationFn: (show: boolean) =>
      appearanceIpc.setLibraryView(appearance.librarySort, !show),
    onSuccess: replace,
  })
  return (
    <SettingRow
      id="show-uninstalled"
      title="Show uninstalled games"
      description="Games you own but haven't installed stay in the library, greyed out."
    >
      <Toggle
        label="Show uninstalled games"
        describedBy="show-uninstalled-desc"
        checked={!appearance.libraryInstalledOnly}
        disabled={save.isPending}
        onChange={(show) => save.mutate(show)}
      />
    </SettingRow>
  )
}
