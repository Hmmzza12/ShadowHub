import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  cloudIpc as ipc,
  cloudError,
  pollUnlessSessionEnded,
  type CloudAction,
  type CloudManifest,
  type CloudView,
  type CloudBinding,
} from '@/lib/cloud-ipc'
import { saveIpc, type SaveProfileView } from '@/lib/save-ipc'
import { Button } from '@/components/feedback/button'
import { Chip, RowActions } from '@/features/settings/settings-controls'

export function CloudSaves({ gameId }: { gameId?: string }) {
  const view = useQuery({
    queryKey: ['cloud', 'view'],
    queryFn: ipc.view,
    retry: false,
    refetchInterval: 3000,
  })
  const local = useQuery({
    queryKey: ['saves', gameId ?? null],
    queryFn: () => saveIpc.view(gameId ?? null),
    retry: false,
    enabled: !!view.data?.account,
  })
  const client = useQueryClient()
  const bindings = view.data?.bindings ?? []
  const uploadable = bindings.filter(
    (b) =>
      b.enabled && b.state !== 'conflict' && b.state !== 'deleted_remotely',
  )
  const uploadAll = useMutation({
    mutationFn: async () => {
      for (const binding of uploadable)
        await ipc.action({
          type: 'enqueue',
          profile: binding.profileId,
          action: 'sync',
          confirmed: false,
          review_local: null,
          review_remote: null,
        })
    },
    onSettled: () => client.invalidateQueries({ queryKey: ['cloud'] }),
  })
  return (
    <section className="sh-set-sec" aria-label="Cloud Saves">
      <div className="sh-set-sec__head">
        <h2 className="sh-set-sec__label">Cloud saves</h2>
        {view.data?.account && !gameId ? (
          <span className="sh-set-buttons">
            <Button
              variant="secondary"
              disabled={uploadable.length === 0 || view.data.busy}
              busy={uploadAll.isPending}
              busyLabel="Queuing…"
              onClick={() => uploadAll.mutate()}
            >
              Upload all now
            </Button>
          </span>
        ) : null}
      </div>
      {!view.data?.account ? (
        <p className="sh-set-note">
          Cloud backup is not enabled. Local backup is free and needs no
          account; Cloud backup is an optional paid service.
        </p>
      ) : (
        <>
          {view.error && (
            <p className="sh-set-error" role="alert">
              {cloudError(view.error)}
            </p>
          )}
          {!view.data.account.recoveryConfirmed && (
            <p className="sh-set-note">
              Complete recovery-key setup in Settings before connecting save
              profiles.
            </p>
          )}
          {local.isPending && (
            <p className="sh-set-note" role="status">
              Loading local save profiles…
            </p>
          )}
          {local.error && (
            <p className="sh-set-error" role="alert">
              Local save profiles are unavailable. Check Local Saves before
              enabling Cloud.
            </p>
          )}
          {local.data?.profiles.length === 0 && (
            <p className="sh-set-note">
              Create an approved local save profile first. Cloud does not
              discover additional files.
            </p>
          )}
          {local.data && local.data.profiles.length > 0 ? (
            <div className="sh-set-grp">
              {local.data.profiles
                .filter((p) => !gameId || p.profile.gameId === gameId)
                .map((p) => (
                  <CloudProfile
                    key={p.profile.id}
                    local={p}
                    title={local.data!.gameTitles[p.profile.gameId]}
                    view={view.data!}
                    binding={bindings.find((b) => b.profileId === p.profile.id)}
                  />
                ))}
            </div>
          ) : null}
          {uploadAll.isError ? (
            <p className="sh-set-error" role="alert">
              {cloudError(uploadAll.error)}
            </p>
          ) : null}
          <p className="sh-set-note">
            Advanced: to inspect an encrypted Cloud profile or map its folders,
            open a game’s row and choose Set up… or History.
          </p>
        </>
      )}
    </section>
  )
}

function CloudProfile({
  local,
  title,
  view,
  binding,
}: {
  local: SaveProfileView
  title?: string
  view: CloudView
  binding?: CloudBinding
}) {
  const client = useQueryClient()
  const [remote, setRemote] = useState('')
  const [manifest, setManifest] = useState<CloudManifest | null>(null)
  const [cloudRoots, setCloudRoots] = useState<string[]>([])
  const [mapping, setMapping] = useState<Record<string, string>>({})
  const [consent, setConsent] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [page, setPage] = useState(0)
  const [cursors, setCursors] = useState<string[]>([])
  const [confirm, setConfirm] = useState<{
    text: string
    action: CloudAction
  } | null>(null)
  const [notice, setNotice] = useState('')
  const profiles = useQuery({
    queryKey: ['cloud', 'profiles'],
    queryFn: ipc.profiles,
    enabled: !binding && !!view.account?.recoveryConfirmed,
    retry: false,
  })
  const history = useQuery({
    queryKey: ['cloud', 'history', local.profile.id, cursors.at(-1) ?? null],
    queryFn: () => ipc.history(local.profile.id, cursors.at(-1) ?? null),
    enabled: !!binding && expanded,
    retry: false,
    refetchInterval: expanded ? pollUnlessSessionEnded(5000) : false,
  })
  const summary = useQuery({
    queryKey: [
      'cloud',
      'summary',
      binding?.remoteProfileId,
      history.data?.head,
    ],
    queryFn: () => ipc.inspect(binding!.remoteProfileId),
    enabled: !!binding && expanded && !!history.data?.head,
    retry: false,
  })
  const refresh = async () => {
    await client.invalidateQueries({ queryKey: ['cloud'] })
    await client.invalidateQueries({ queryKey: ['saves'] })
  }
  const action = useMutation({
    mutationFn: async (operation: () => Promise<void>) => operation(),
    onSuccess: async () => {
      setConfirm(null)
      setConsent(false)
      setNotice('Cloud action accepted. Watch the status for the result.')
      await refresh()
    },
    onError: () => setNotice(''),
  })
  const send = (value: CloudAction) => action.mutate(() => ipc.action(value))
  const busy = view.busy || action.isPending
  const roots = cloudRoots
  function review(kind: 'keep_local' | 'use_cloud' | 'keep_both') {
    const text = {
      keep_local:
        'Keep this PC’s latest observed snapshot in Cloud? The opposing Cloud branch remains in history.',
      use_cloud:
        'Import and restore the reviewed Cloud version into this profile’s approved save roots? Close the game first. Phase 11 creates a safety snapshot and performs the restore. New local changes require another review.',
      keep_both:
        'Preserve both histories without changing live save files? No binary merge will be attempted.',
    }[kind]
    setConfirm({
      text,
      action: {
        type: 'enqueue',
        profile: local.profile.id,
        action: kind,
        confirmed: true,
        review_local: view.localHeads[local.profile.id] ?? null,
        review_remote: binding?.remoteHead ?? null,
      },
    })
  }
  const localHead = local.history.find(
    (s) => s.id === view.localHeads[local.profile.id],
  )
  const state = binding ? cloudState(binding) : null
  return (
    <div className="sh-set-row sh-set-row--extra">
      <div className="sh-set-row__text">
        <div className="sh-set-row__title">{title ?? local.profile.name}</div>
        <div className="sh-set-row__desc">
          {!binding
            ? 'Not in Cloud yet.'
            : state?.tone === 'warn'
              ? state.line
              : binding.lastSync
                ? `Last upload ${new Date(binding.lastSync).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`
                : 'Not uploaded yet.'}
        </div>
      </div>
      <RowActions>
        {state ? <Chip tone={state.tone}>{state.label}</Chip> : null}
        <button
          type="button"
          className="sh-set-link"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded
            ? 'Close'
            : !binding
              ? 'Set up…'
              : state?.label === 'Different on 2 PCs'
                ? 'Choose version…'
                : 'History'}
        </button>
      </RowActions>
      {expanded ? (
        <div className="sh-set-row__extra sh-cloud-profile">
          <p>
            Local history: {local.history.length} snapshots.{' '}
            {local.profile.active
              ? 'Approved local roots.'
              : 'Local profile needs revalidation.'}
          </p>
          {!binding ? (
            <div className="settings-form">
              <label>
                Cloud profile
                <select
                  value={remote}
                  onChange={(e) => {
                    setRemote(e.target.value)
                    setManifest(null)
                    setCloudRoots([])
                    setMapping({})
                    setConsent(false)
                  }}
                >
                  <option value="">Create a new Cloud profile</option>
                  {profiles.data?.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.id}
                      {p.head ? ' · Has history' : ' · Empty'}
                    </option>
                  ))}
                </select>
              </label>
              {profiles.error && (
                <p role="alert">{cloudError(profiles.error)}</p>
              )}
              {remote && (
                <button
                  className="settings-button secondary"
                  disabled={busy}
                  onClick={() =>
                    action.mutate(async () => {
                      const inspected = await ipc.inspect(remote)
                      setManifest(inspected.manifest)
                      setCloudRoots(inspected.roots)
                      setMapping({})
                      setConsent(false)
                    })
                  }
                >
                  Inspect encrypted Cloud profile
                </button>
              )}
              {roots.map((root) => (
                <label key={root}>
                  Map Cloud root {root} (
                  {manifest?.files.filter((f) => f.rootId === root).length}{' '}
                  files)
                  <select
                    value={mapping[root] ?? ''}
                    onChange={(e) => {
                      setMapping({ ...mapping, [root]: e.target.value })
                      setConsent(false)
                    }}
                  >
                    <option value="">Choose an approved local root</option>
                    {local.roots.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.path}
                      </option>
                    ))}
                  </select>
                  <span className="field-help">
                    Example:{' '}
                    {manifest?.files.find((f) => f.rootId === root)?.path}
                  </span>
                </label>
              ))}
              <label>
                <input
                  type="checkbox"
                  checked={consent}
                  onChange={(e) => setConsent(e.target.checked)}
                />
                I approve encrypted Cloud transfer of this synthetic save
                profile and the root mapping above. No other folders are
                included.
              </label>
              <button
                className="settings-button"
                disabled={
                  busy ||
                  !consent ||
                  !local.profile.active ||
                  !view.account?.recoveryConfirmed ||
                  (!!remote &&
                    (!manifest ||
                      roots.some((r) => !mapping[r]) ||
                      new Set(Object.values(mapping)).size !== roots.length))
                }
                onClick={() =>
                  send({
                    type: 'bind_profile',
                    profile: local.profile.id,
                    remote: remote || null,
                    mapping,
                    enabled: false,
                    confirmed: consent,
                  })
                }
              >
                Connect this save profile
              </button>
            </div>
          ) : (
            <>
              <p role="status">
                Cloud status: {binding.state.replaceAll('_', ' ')}. Last
                acknowledged sync:{' '}
                {binding.lastSync
                  ? new Date(binding.lastSync).toLocaleString()
                  : 'Never'}
                .
              </p>
              {binding.errorCode && (
                <p role="alert">{cloudError(binding.errorCode)}</p>
              )}
              <label>
                <input
                  type="checkbox"
                  checked={binding.enabled}
                  disabled={busy}
                  onChange={(e) =>
                    send({
                      type: 'toggle',
                      profile: local.profile.id,
                      enabled: e.target.checked,
                    })
                  }
                />
                Automatically queue Cloud backup after local post-session backup
              </label>
              <div className="settings-actions">
                <button
                  className="settings-button"
                  disabled={busy}
                  onClick={() =>
                    send({
                      type: 'enqueue',
                      profile: local.profile.id,
                      action: 'sync',
                      confirmed: false,
                      review_local: null,
                      review_remote: null,
                    })
                  }
                >
                  Sync Now
                </button>
                <button
                  className="settings-button secondary"
                  disabled={action.isPending}
                  onClick={() => send({ type: 'cancel' })}
                >
                  Cancel transfers
                </button>
                <button
                  className="settings-button secondary"
                  disabled={busy}
                  onClick={() =>
                    setConfirm({
                      text: 'Discard this queued or paused transfer? Its staging files are removed; local and committed Cloud history are preserved.',
                      action: {
                        type: 'discard',
                        profile: local.profile.id,
                        confirmed: true,
                      },
                    })
                  }
                >
                  Discard paused transfer
                </button>
              </div>
              <h4>Compare histories</h4>
              <p>
                This PC:{' '}
                {localHead
                  ? `${new Date(localHead.createdAt).toLocaleString()} · ${localHead.changedFiles} changed files · ${localHead.totalBytes.toLocaleString()} bytes`
                  : 'No observed local snapshot yet.'}
              </p>
              {history.error && <p role="alert">{cloudError(history.error)}</p>}
              {history.data?.head_snapshot ? (
                <p>
                  Cloud:{' '}
                  {new Date(
                    history.data.head_snapshot.captured_at,
                  ).toLocaleString()}{' '}
                  · Device {history.data.head_snapshot.device_id}. Clock times
                  are descriptive, not conflict tie-breakers.
                </p>
              ) : (
                <p>No Cloud head available.</p>
              )}
              {summary.data && (
                <p>
                  Cloud file summary: {summary.data.manifest.files.length} files
                  ·{' '}
                  {summary.data.manifest.files
                    .reduce((total, file) => total + file.size, 0)
                    .toLocaleString()}{' '}
                  bytes. Decrypted locally; not a binary merge preview.
                </p>
              )}
              {summary.error && <p role="alert">{cloudError(summary.error)}</p>}
              <div className="settings-actions">
                <button
                  className="settings-button secondary"
                  disabled={busy || !localHead}
                  onClick={() => review('keep_local')}
                >
                  Keep this PC
                </button>
                <button
                  className="settings-button secondary"
                  disabled={busy || !binding.remoteHead}
                  onClick={() => review('use_cloud')}
                >
                  Use cloud version
                </button>
                <button
                  className="settings-button secondary"
                  disabled={busy || !localHead || !binding.remoteHead}
                  onClick={() => review('keep_both')}
                >
                  Keep both histories
                </button>
              </div>
              <h4>Cloud history</h4>
              <p className="field-help">
                Import a retained version into Local Saves, then use its
                confirmed Restore action. Import alone never writes live saves.
              </p>
              {history.isPending && <p role="status">Loading Cloud history…</p>}
              {history.data?.snapshots.length === 0 && (
                <p>No Cloud versions have been committed.</p>
              )}
              {history.data?.snapshots
                .slice(page * 10, page * 10 + 10)
                .map((s) => (
                  <p key={s.id}>
                    {new Date(s.captured_at).toLocaleString()} · {s.device_id} ·{' '}
                    {s.state}
                    {s.preserved ? ' · Preserved branch' : ''}
                    {s.id === history.data.head ? ' · Current Cloud head' : ''}
                    <button
                      className="settings-button secondary"
                      disabled={busy || s.state !== 'ready'}
                      onClick={() =>
                        setConfirm({
                          text: 'Import this encrypted historical version into local snapshot history? Live saves and sync heads will not change. Restore it separately in Local Saves if needed.',
                          action: {
                            type: 'import_version',
                            profile: local.profile.id,
                            snapshot: s.id,
                            confirmed: true,
                          },
                        })
                      }
                    >
                      Import for local restore
                    </button>
                  </p>
                ))}
              {!!history.data && history.data.snapshots.length > 10 && (
                <div className="settings-actions">
                  <button
                    className="settings-button secondary"
                    disabled={page === 0}
                    onClick={() => setPage(page - 1)}
                  >
                    Previous versions
                  </button>
                  <button
                    className="settings-button secondary"
                    disabled={(page + 1) * 10 >= history.data.snapshots.length}
                    onClick={() => setPage(page + 1)}
                  >
                    Next versions
                  </button>
                </div>
              )}
              {history.data?.next && (
                <button
                  className="settings-button secondary"
                  disabled={history.isFetching}
                  onClick={() => {
                    setCursors([...cursors, history.data!.next!])
                    setPage(0)
                  }}
                >
                  Load older history
                </button>
              )}
              {cursors.length > 0 && (
                <button
                  className="settings-button secondary"
                  onClick={() => {
                    setCursors(cursors.slice(0, -1))
                    setPage(0)
                  }}
                >
                  Return to newer history
                </button>
              )}
            </>
          )}
          {confirm && (
            <fieldset className="settings-form">
              <legend>Confirm save action</legend>
              <p>{confirm.text}</p>
              <button
                className="settings-button"
                disabled={busy}
                onClick={() =>
                  action.mutate(async () => {
                    if (confirm.action.type === 'enqueue')
                      await ipc.action({
                        type: 'discard',
                        profile: local.profile.id,
                        confirmed: true,
                      })
                    await ipc.action(confirm.action)
                  })
                }
              >
                Confirm save action
              </button>
              <button
                className="settings-button secondary"
                onClick={() => setConfirm(null)}
              >
                Cancel
              </button>
            </fieldset>
          )}
          {action.error && <p role="alert">{cloudError(action.error)}</p>}
          {action.isPending && <p role="status">Working…</p>}
          {notice && <p role="status">{notice}</p>}
        </div>
      ) : null}
    </div>
  )
}

/** A Cloud save's state in words (Settings redesign): Synced, Uploading, Different on 2 PCs, … */
function cloudState(binding: CloudBinding): {
  label: string
  tone?: 'ok' | 'info' | 'warn'
  line?: string
} {
  // A conflict or a removal is named even while the game's Cloud sync is paused.
  if (
    !binding.enabled &&
    binding.state !== 'conflict' &&
    binding.state !== 'deleted_remotely'
  )
    return { label: 'Paused' }
  switch (binding.state) {
    case 'synced':
      return { label: 'Synced', tone: 'ok' }
    case 'uploading':
    case 'queued':
      return { label: 'Uploading', tone: 'info' }
    case 'download_available':
      return { label: 'Newer in Cloud', tone: 'info' }
    case 'conflict':
      return {
        label: 'Different on 2 PCs',
        tone: 'warn',
        line: 'Played on both PCs since the last sync. Pick which save to keep.',
      }
    case 'deleted_remotely':
      return {
        label: 'Removed from Cloud',
        tone: 'warn',
        line: 'Removed from Cloud on another PC. The copies on this PC are safe.',
      }
    case 'paused':
      return { label: 'Paused' }
    default:
      return binding.errorCode
        ? {
            label: 'Needs attention',
            tone: 'warn',
            line: cloudError(binding.errorCode),
          }
        : { label: binding.state.replaceAll('_', ' ') }
  }
}
