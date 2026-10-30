import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { cloudIpc as ipc, cloudError, type CloudPin } from '@/lib/cloud-ipc'
import { saveIpc, saveError } from '@/lib/save-ipc'

const when = (ms: number) => new Date(ms).toLocaleString()
const problem = (error: unknown) =>
  String(error).startsWith('save_') ? saveError(error) : cloudError(error)
// Without a Cloud account (or before the recovery key is entered) there is
// nothing to show: local backups and pins above stay free.
const HIDDEN = ['cloud_not_connected', 'cloud_key_locked']

/** Restore points for one game (Plus): pinned Cloud versions with a name. */
export function RestorePoints({ gameId }: { gameId: string }) {
  const client = useQueryClient()
  const [label, setLabel] = useState('')
  const [profile, setProfile] = useState('')
  const [renaming, setRenaming] = useState<{ id: string; label: string }>()
  const [confirm, setConfirm] = useState<{
    kind: 'restore' | 'delete'
    pin: CloudPin
  }>()
  const [notice, setNotice] = useState('')
  const pins = useQuery({
    queryKey: ['cloud', 'pins'],
    queryFn: ipc.pins,
    retry: false,
  })
  const local = useQuery({
    queryKey: ['saves', gameId],
    queryFn: () => saveIpc.view(gameId),
    retry: false,
  })
  const profiles = local.data?.profiles.map((p) => p.profile) ?? []
  const chosen = profile || profiles[0]?.id || ''
  const mine = (pins.data?.pins ?? []).filter((p) =>
    profiles.some((x) => x.id === p.profileId),
  )
  const action = useMutation({
    mutationFn: async (run: () => Promise<string>) => run(),
    onSuccess: async (message) => {
      setNotice(message)
      setConfirm(undefined)
      setRenaming(undefined)
      setLabel('')
      await client.invalidateQueries({ queryKey: ['cloud', 'pins'] })
      await client.invalidateQueries({ queryKey: ['saves'] })
    },
  })
  if (pins.error && HIDDEN.includes(String(pins.error))) return null
  const readOnly = pins.data?.readOnly ?? true
  return (
    <section className="settings-panel" aria-label="Restore points">
      <h3>Restore points</h3>
      <p>
        Named Cloud versions of this game's saves, kept beyond your history
        window and available on every PC. Up to 10 per game.
      </p>
      {pins.isPending && <p role="status">Loading restore points…</p>}
      {pins.error && <p role="alert">{cloudError(pins.error)}</p>}
      {pins.data && readOnly && (
        <p>
          {mine.length
            ? 'Your plan no longer includes creating restore points. The ones you have stay: you can restore or delete them.'
            : 'Restore points are part of Cloud Plus.'}
        </p>
      )}
      {pins.data && !readOnly && profiles.length > 0 && (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            action.mutate(async () => {
              await ipc.pinCreate(chosen, label)
              return 'Restore point created.'
            })
          }}
        >
          {profiles.length > 1 && (
            <label>
              Save profile{' '}
              <select
                value={chosen}
                onChange={(e) => setProfile(e.target.value)}
              >
                {profiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label>
            Name{' '}
            <input
              value={label}
              maxLength={80}
              placeholder="Before final boss"
              onChange={(e) => setLabel(e.target.value)}
            />
          </label>
          <button
            type="submit"
            disabled={!label.trim() || action.isPending || !chosen}
          >
            {action.isPending
              ? 'Uploading and pinning…'
              : 'Create restore point'}
          </button>
        </form>
      )}
      {mine.length > 0 && (
        <ul aria-label="Restore points for this game">
          {mine.map((p) => (
            <li key={p.snapshotId}>
              {renaming?.id === p.snapshotId ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault()
                    action.mutate(async () => {
                      await ipc.pinRename(p.snapshotId, renaming.label)
                      return 'Restore point renamed.'
                    })
                  }}
                >
                  <input
                    aria-label="New name"
                    value={renaming.label}
                    maxLength={80}
                    onChange={(e) =>
                      setRenaming({ id: p.snapshotId, label: e.target.value })
                    }
                  />
                  <button type="submit" disabled={!renaming.label.trim()}>
                    Save name
                  </button>
                </form>
              ) : (
                <>
                  {p.label ?? 'Unnamed restore point'} · {when(p.capturedAt)} ·{' '}
                  {p.thisPc ? 'from this PC' : 'from another PC'}
                </>
              )}{' '}
              <button
                type="button"
                onClick={() => setConfirm({ kind: 'restore', pin: p })}
              >
                Restore
              </button>
              {!readOnly && renaming?.id !== p.snapshotId && (
                <button
                  type="button"
                  onClick={() =>
                    setRenaming({ id: p.snapshotId, label: p.label ?? '' })
                  }
                >
                  Rename
                </button>
              )}
              <button
                type="button"
                onClick={() => setConfirm({ kind: 'delete', pin: p })}
              >
                Delete
              </button>
            </li>
          ))}
        </ul>
      )}
      {confirm && (
        <div role="alertdialog" aria-label="Confirm restore point action">
          <p>
            {confirm.kind === 'restore'
              ? `Restore "${confirm.pin.label ?? 'this restore point'}" on this PC? A safety snapshot of the current save is kept first.`
              : `Delete "${confirm.pin.label ?? 'this restore point'}"? The version then follows normal history and may be removed if it is older than your plan's window.`}
          </p>
          <button
            type="button"
            disabled={action.isPending}
            onClick={() =>
              action.mutate(async () => {
                if (confirm.kind === 'restore') {
                  await ipc.pinRestore(confirm.pin.snapshotId)
                  return 'Restored. A safety snapshot of the previous save was kept.'
                }
                await ipc.pinDelete(confirm.pin.snapshotId)
                return 'Restore point deleted.'
              })
            }
          >
            {confirm.kind === 'restore' ? 'Restore now' : 'Delete'}
          </button>
          <button type="button" onClick={() => setConfirm(undefined)}>
            Cancel
          </button>
        </div>
      )}
      {notice && <p role="status">{notice}</p>}
      {action.error && <p role="alert">{problem(action.error)}</p>}
    </section>
  )
}
