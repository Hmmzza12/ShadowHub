import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useIsStudio } from '@/features/appearance/appearance-context'
import type { LibrarySource } from '@/lib/ipc'
import {
  saveIpc as ipc,
  saveError,
  type SaveProfileView,
  type SaveSnapshot,
  type SaveCandidate,
} from '@/lib/save-ipc'

const emptyFilters = { extensions: [], include: [], exclude: [] }
const bytes = (n: number) =>
  `${(n / 1024 / 1024).toLocaleString(undefined, { maximumFractionDigits: 2 })} MiB`
const reason = (value: string) =>
  ({
    manual: 'Manual backup',
    post_session: 'After play session',
    pre_restore: 'Before restore',
    external: 'External change',
  })[value] ?? value
type Confirm = {
  kind: 'backup' | 'restore' | 'recover'
  id: string
  label: string
}

export function SaveManagement({
  gameId,
  gameTitle,
  sources = [],
  compact = false,
  addOpen = false,
  discoverSignal = 0,
}: {
  gameId: string
  gameTitle?: string
  sources?: LibrarySource[]
  /** A game's Saves tab: no panel heading; the tools sit in one disclosure under the Protected card. */
  compact?: boolean
  /** Opens the disclosure (and the form for adding a save profile). */
  addOpen?: boolean
  /** Counts up each time the tab asks to look for the game's save locations. */
  discoverSignal?: number
}) {
  const client = useQueryClient()
  const [name, setName] = useState('Default')
  const [paths, setPaths] = useState('')
  const [consent, setConsent] = useState(false)
  const [source, setSource] = useState('')
  const [definition, setDefinition] = useState('')
  const [candidates, setCandidates] = useState<SaveCandidate[]>([])
  const [notice, setNotice] = useState('')
  const [confirm, setConfirm] = useState<Confirm | null>(null)
  const [closed, setClosed] = useState(false)
  const [page, setPage] = useState(0)
  const view = useQuery({
    queryKey: ['saves', gameId],
    queryFn: () => ipc.view(gameId),
    retry: false,
    refetchInterval: 5000,
  })
  const refresh = () => client.invalidateQueries({ queryKey: ['saves'] })
  const action = useMutation({
    mutationFn: async (operation: () => Promise<string>) => operation(),
    onSuccess: async (message) => {
      setNotice(message)
      setConfirm(null)
      setClosed(false)
      await refresh()
    },
  })
  const busy = action.isPending || !!view.data?.busy
  const ask = (next: Confirm) => {
    setClosed(false)
    setConfirm(next)
    action.reset()
  }
  // "Look in Steam's save folder" on the tab: the same discovery, asked once per press.
  const discover = useMutation({
    mutationFn: async () => ipc.discover(gameId, null),
    onSuccess: (found) => {
      setCandidates(found)
      setNotice(
        found.length
          ? `${found.length} ${found.length === 1 ? 'folder' : 'folders'} found. Review the one you want to use.`
          : 'Nothing in Steam’s save folder for this game. Add the exact folder.',
      )
    },
  })
  useEffect(() => {
    if (discoverSignal > 0) discover.mutate()
    // Only a new press asks again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [discoverSignal])
  const inner = (
    <>
      {view.isPending && <p role="status">Loading local save history…</p>}
      {view.error && <p role="alert">{saveError(view.error)}</p>}
      <details open={addOpen || undefined}>
        <summary>Add a save profile or discover locations</summary>
        <form
          className="settings-form"
          onSubmit={(e) => {
            e.preventDefault()
            action.mutate(async () => {
              const roots = paths
                .split('\n')
                .map((p) => p.trim())
                .filter(Boolean)
                .map((path) => ({
                  path,
                  filters:
                    candidates.find((c) => c.path === path)?.filters ??
                    emptyFilters,
                }))
              await ipc.create(gameId, name.trim(), roots, source || null)
              setPaths('')
              setConsent(false)
              return 'Profile saved. Use Inspect scope to check availability, file count and size.'
            })
          }}
        >
          <label>
            Profile name
            <input
              required
              maxLength={80}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label>
            Source attribution
            <select value={source} onChange={(e) => setSource(e.target.value)}>
              <option value="">
                Game-wide (stays with the original game on split)
              </option>
              {sources.map((s) => (
                <option key={s.gameSourceId} value={s.gameSourceId}>
                  {s.sourceLabel}
                </option>
              ))}
            </select>
          </label>
          <label>
            Exact save paths, one file or directory per line
            <textarea
              required
              rows={4}
              value={paths}
              onChange={(e) => {
                setPaths(e.target.value)
                setConsent(false)
              }}
              maxLength={32768 * 16}
            />
          </label>
          <p className="field-help">
            Up to 16 local roots. Directories include their descendants within
            safety limits. Do not choose the Windows folder, a drive, or your
            whole user profile.
          </p>
          <label>
            <input
              type="checkbox"
              checked={consent}
              onChange={(e) => setConsent(e.target.checked)}
            />
            I reviewed these exact paths and approve local backups for this
            game/profile.
          </label>
          <button disabled={busy || !consent || !paths.trim() || !name.trim()}>
            Add profile
          </button>
        </form>
        <div className="settings-form">
          <label>
            Optional compatible save-definition JSON
            <textarea
              value={definition}
              onChange={(e) => setDefinition(e.target.value)}
              maxLength={131072}
              rows={3}
            />
          </label>
          <p className="field-help">
            Leave blank for supported platform conventions. Definitions must
            match this game exactly; discovery does not grant file access or run
            scripts.
          </p>
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              action.mutate(async () => {
                const found = await ipc.discover(
                  gameId,
                  definition.trim() || null,
                )
                setCandidates(found)
                return found.length
                  ? `${found.length} ${found.length === 1 ? 'folder' : 'folders'} found. Review the one you want to use.`
                  : 'Nothing in Steam’s save folder for this game. Add the exact folder.'
              })
            }
          >
            Discover locations
          </button>
          {candidates.map((c, i) => (
            <div className="extension-row" key={`${c.path}-${i}`}>
              <strong>{c.profile}</strong>
              <p>{c.path}</p>
              <p>{c.message}</p>
              <button
                type="button"
                disabled={!c.available || busy}
                onClick={() => {
                  const group = candidates.filter(
                    (x) => x.profile === c.profile && x.available,
                  )
                  setPaths(group.map((x) => x.path).join('\n'))
                  setName(c.profile)
                  setConsent(false)
                }}
              >
                Review this profile
              </button>
            </div>
          ))}
        </div>
      </details>
      {notice && <p role="status">{notice}</p>}
      {action.error && <p role="alert">{saveError(action.error)}</p>}
      {action.isPending && (
        <p role="status">
          Working locally. Do not close the application during restore.
        </p>
      )}
      {confirm && (
        <fieldset className="save-confirm">
          <legend>
            {confirm.kind === 'backup'
              ? 'Back up now'
              : confirm.kind === 'restore'
                ? 'Restore selected version'
                : 'Recover originals'}
          </legend>
          <p>{confirm.label}</p>
          <p>
            {confirm.kind === 'restore'
              ? 'Current matching files will be replaced. Files added since this version within the approved scope will be removed. A verified pre-restore snapshot is required.'
              : confirm.kind === 'recover'
                ? 'Restore retained originals from this interrupted operation only when current files match its journal. External changes cause a safe stop.'
                : 'Read only the selected save profile and publish a local snapshot if content changed.'}
          </p>
          <label>
            <input
              type="checkbox"
              checked={closed}
              onChange={(e) => setClosed(e.target.checked)}
            />
            The game is closed; I confirm this operation on the displayed
            profile.
          </label>
          <div className="form-actions">
            <button
              disabled={busy || !closed}
              onClick={() =>
                action.mutate(async () => {
                  if (confirm.kind === 'backup')
                    return (await ipc.backup(confirm.id)).message
                  if (confirm.kind === 'restore') {
                    await ipc.restore(confirm.id)
                    return 'Restore completed. The previous contents remain in a Before restore snapshot.'
                  }
                  await ipc.recover(confirm.id)
                  return 'Recovery checked and completed.'
                })
              }
            >
              Confirm {confirm.kind}
            </button>
            <button disabled={busy} onClick={() => setConfirm(null)}>
              Cancel
            </button>
          </div>
        </fieldset>
      )}
      {view.data?.profiles.length === 0 && (
        <p>
          No save profiles yet. Add the exact folder where this game keeps its
          saves. For a Steam game, Discover locations looks in Steam’s save
          folder.
        </p>
      )}
      {view.data?.profiles.slice(page * 10, (page + 1) * 10).map((p) => (
        <ProfilePanel
          key={p.profile.id}
          data={p}
          title={
            gameTitle ??
            view.data.gameTitles[p.profile.gameId] ??
            p.profile.gameId
          }
          busy={busy}
          onSaved={refresh}
          run={(operation) => action.mutate(operation)}
          ask={ask}
        />
      ))}
      {view.data && view.data.profiles.length > 10 && (
        <div className="form-actions">
          <button disabled={page === 0} onClick={() => setPage(page - 1)}>
            Previous profiles
          </button>
          <span>Page {page + 1}</span>
          <button
            disabled={(page + 1) * 10 >= view.data.profiles.length}
            onClick={() => setPage(page + 1)}
          >
            More profiles
          </button>
        </div>
      )}
      {view.data?.jobs
        .filter(
          (j) =>
            ['prepared', 'applying', 'needs_recovery'].includes(j.state) ||
            j.errorCode,
        )
        .map((j) => (
          <div className="extension-row" key={j.id}>
            <p role="alert">
              This restore didn’t finish.{' '}
              {j.errorCode
                ? saveError(j.errorCode)
                : 'Check it before backing up or restoring again.'}
            </p>
            <p>Safety version: {new Date(j.createdAt).toLocaleString()}</p>
            <button
              disabled={busy}
              onClick={() =>
                ask({
                  kind: 'recover',
                  id: j.id,
                  label:
                    view.data.profiles.find((p) => p.profile.id === j.profileId)
                      ?.profile.name ?? 'Save profile',
                })
              }
            >
              Recover originals
            </button>
          </div>
        ))}
    </>
  )
  return compact ? (
    <details className="sh-saves-tools" open={addOpen || undefined}>
      <summary>Locations and restore</summary>
      <section
        className="settings-panel save-management"
        aria-label="Save Management"
      >
        {inner}
      </section>
    </details>
  ) : (
    <section
      className="settings-panel save-management"
      aria-label="Save Management"
    >
      {inner}
    </section>
  )
}

function ProfilePanel({
  data,
  title,
  busy,
  onSaved,
  run,
  ask,
}: {
  data: SaveProfileView
  title: string
  busy: boolean
  onSaved: () => Promise<unknown>
  run: (op: () => Promise<string>) => void
  ask: (c: Confirm) => void
}) {
  const p = data.profile
  // ST7: in Studio the version history is the list you see, not a closed disclosure.
  const studio = useIsStudio()
  const [draft, setDraft] = useState<{
    name: string
    active: boolean
    autoBackup: boolean
  } | null>(null)
  const [reviewed, setReviewed] = useState(false)
  const [page, setPage] = useState(0)
  const value = draft ?? p
  const save = useMutation({
    mutationFn: () =>
      ipc.configure(p.id, value.name, value.active, value.autoBackup, reviewed),
    onSuccess: async () => {
      setDraft(null)
      setReviewed(false)
      await onSaved()
    },
  })
  return (
    <section className="extension-row" aria-label={`Save profile ${p.name}`}>
      <h4>
        {title} · {p.name}
      </h4>
      <p>
        {p.active
          ? 'Active approved profile'
          : 'Inactive: review paths and revalidate before use'}{' '}
        · Auto-backup {p.autoBackup ? 'on' : 'off'}
      </p>
      <p>
        {data.history.length === 2000
          ? 'Latest 2,000 recorded versions'
          : `${data.history.length} recorded versions`}{' '}
        · {bytes(data.bytes)} ·{' '}
        {data.history[0]
          ? `Last backup ${new Date(data.history[0].createdAt).toLocaleString()}`
          : 'No backups yet'}
      </p>
      <details>
        <summary>Approved scope and profile settings</summary>
        {data.roots.map((r) => (
          <div key={r.id}>
            <p>
              {r.kind}: {r.path}
            </p>
            <p className="field-help">
              {r.origin} · {r.confidence} · Filters: {r.filtersJson}
            </p>
          </div>
        ))}
        <button
          disabled={busy || !p.active}
          onClick={() =>
            run(async () => {
              const s = await ipc.inspect(p.id)
              return `${p.name}: available, ${s.fileCount} files, ${bytes(s.bytes)}. Scope verified.`
            })
          }
        >
          Inspect scope
        </button>
        <form
          className="settings-form"
          onSubmit={(e) => {
            e.preventDefault()
            save.mutate()
          }}
        >
          <label>
            Profile label
            <input
              value={value.name}
              maxLength={80}
              required
              onChange={(e) => setDraft({ ...value, name: e.target.value })}
            />
          </label>
          <label>
            <input
              type="checkbox"
              checked={value.active}
              onChange={(e) => setDraft({ ...value, active: e.target.checked })}
            />
            Profile active
          </label>
          <label>
            <input
              type="checkbox"
              checked={value.autoBackup}
              onChange={(e) =>
                setDraft({ ...value, autoBackup: e.target.checked })
              }
            />
            Back up this profile after play sessions
          </label>
          <label>
            <input
              type="checkbox"
              checked={reviewed}
              onChange={(e) => setReviewed(e.target.checked)}
            />
            I reviewed and approve the exact paths shown above.
          </label>
          <button
            disabled={busy || save.isPending || (value.active && !reviewed)}
          >
            Save and revalidate profile
          </button>
          {save.error && <p role="alert">{saveError(save.error)}</p>}
        </form>
      </details>
      <button
        disabled={busy || !p.active}
        onClick={() =>
          ask({ kind: 'backup', id: p.id, label: `${title} · ${p.name}` })
        }
      >
        Backup Now
      </button>
      <details open={studio || undefined} className="save-history">
        <summary>Version history</summary>
        {data.history.length === 0 && (
          <p>No snapshots yet. Backup Now creates the first version.</p>
        )}
        {data.history.slice(page * 20, (page + 1) * 20).map((s, i) => (
          <SnapshotRow
            key={s.id}
            snapshot={s}
            latest={page === 0 && i === 0}
            busy={busy}
            active={p.active}
            label={`${title} · ${p.name}`}
            run={run}
            ask={ask}
          />
        ))}
        {data.history.length > 20 && (
          <div className="form-actions">
            <button disabled={page === 0} onClick={() => setPage(page - 1)}>
              Previous versions
            </button>
            <span>Page {page + 1}</span>
            <button
              disabled={(page + 1) * 20 >= data.history.length}
              onClick={() => setPage(page + 1)}
            >
              More versions
            </button>
          </div>
        )}
      </details>
    </section>
  )
}
function SnapshotRow({
  snapshot: s,
  latest,
  busy,
  active,
  label,
  run,
  ask,
}: {
  snapshot: SaveSnapshot
  latest: boolean
  busy: boolean
  active: boolean
  label: string
  run: (op: () => Promise<string>) => void
  ask: (c: Confirm) => void
}) {
  const [open, setOpen] = useState(false)
  const [page, setPage] = useState(0)
  const manifest = useQuery({
    queryKey: ['saves', 'manifest', s.id],
    queryFn: () => ipc.manifest(s.id),
    enabled: open,
    retry: false,
  })
  return (
    <div className="save-history-row">
      <strong>
        {reason(s.reason)}
        {latest ? ' · Latest' : ''}
        {s.pinned ? ' · Pinned' : ''}
      </strong>
      <p>
        {new Date(s.createdAt).toLocaleString()} · {s.changedFiles} changed
        files · {bytes(s.totalBytes)} · {s.state}
      </p>
      <div className="form-actions">
        <button
          disabled={busy || s.state === 'pruned' || !active}
          onClick={() =>
            ask({
              kind: 'restore',
              id: s.id,
              label: `${label}: ${new Date(s.createdAt).toLocaleString()}`,
            })
          }
        >
          Restore version
        </button>
        <button
          disabled={busy || s.state === 'pruned'}
          onClick={() =>
            run(async () => {
              await ipc.verify(s.id)
              return 'Snapshot contents verified against the manifest.'
            })
          }
        >
          Verify integrity
        </button>
        <button
          disabled={busy || s.state === 'pruned'}
          onClick={() =>
            run(async () => {
              await ipc.pin(s.id, !s.pinned)
              return s.pinned
                ? 'Snapshot unpinned. Other retention protections still apply.'
                : 'Snapshot pinned; automatic retention will preserve it.'
            })
          }
        >
          {s.pinned ? 'Unpin' : 'Pin'}
        </button>
        <button aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? 'Hide files' : 'Inspect files'}
        </button>
      </div>
      {open && (
        <div>
          {manifest.isPending && <p role="status">Loading file manifest…</p>}
          {manifest.error && <p role="alert">{saveError(manifest.error)}</p>}
          {manifest.data?.files.slice(page * 20, (page + 1) * 20).map((f) => (
            <p key={`${f.rootId}/${f.path}`}>
              {f.path} · {bytes(f.size)}
            </p>
          ))}
          {manifest.data?.files.length === 0 && (
            <p>This version contains no files within its approved scope.</p>
          )}
          {manifest.data && manifest.data.files.length > 20 && (
            <div className="form-actions">
              <button disabled={page === 0} onClick={() => setPage(page - 1)}>
                Previous files
              </button>
              <button
                disabled={(page + 1) * 20 >= manifest.data.files.length}
                onClick={() => setPage(page + 1)}
              >
                More files
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
