import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Button } from '@/components/feedback/button'
import { SelectField } from '@/features/settings/settings-controls'
import { cloudIpc as ipc, cloudError, type CloudPin } from '@/lib/cloud-ipc'
import { saveIpc, saveError } from '@/lib/save-ipc'

const when = (ms: number) => new Date(ms).toLocaleString()
const problem = (error: unknown) =>
  /^(cloud|auth|identity|billing|device)_/.test(String(error))
    ? cloudError(error)
    : saveError(error)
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
        window and available on your other PCs. Up to 10 per game.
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
          className="sh-set-form"
          onSubmit={(e) => {
            e.preventDefault()
            action.mutate(async () => {
              await ipc.pinCreate(chosen, label)
              return 'Restore point created.'
            })
          }}
        >
          {profiles.length > 1 && (
            <SelectField
              label="Save profile"
              value={chosen}
              options={profiles.map((p) => ({ value: p.id, label: p.name }))}
              onChange={setProfile}
            />
          )}
          <label className="sh-field">
            <span className="sh-set-select__label">Name</span>
            <input
              className="sh-input"
              value={label}
              maxLength={80}
              placeholder="Before final boss"
              onChange={(e) => setLabel(e.target.value)}
            />
          </label>
          <Button
            type="submit"
            disabled={!label.trim() || action.isPending || !chosen}
          >
            {action.isPending
              ? 'Uploading and pinning…'
              : 'Create restore point'}
          </Button>
        </form>
      )}
      {mine.length > 0 && (
        <ul aria-label="Restore points for this game">
          {mine.map((p) => (
            <li key={p.snapshotId}>
              {renaming?.id === p.snapshotId ? (
                <form
                  className="sh-set-inline"
                  onSubmit={(e) => {
                    e.preventDefault()
                    action.mutate(async () => {
                      await ipc.pinRename(p.snapshotId, renaming.label)
                      return 'Restore point renamed.'
                    })
                  }}
                >
                  <input
                    className="sh-input"
                    aria-label="New name"
                    value={renaming.label}
                    maxLength={80}
                    onChange={(e) =>
                      setRenaming({ id: p.snapshotId, label: e.target.value })
                    }
                  />
                  <Button type="submit" disabled={!renaming.label.trim()}>
                    Save name
                  </Button>
                </form>
              ) : (
                <>
                  {p.label ?? 'Unnamed restore point'} · {when(p.capturedAt)} ·{' '}
                  {p.thisPc ? 'from this PC' : 'from another PC'}
                </>
              )}{' '}
              <Button onClick={() => setConfirm({ kind: 'restore', pin: p })}>
                Restore
              </Button>
              {!readOnly && renaming?.id !== p.snapshotId && (
                <Button
                  onClick={() =>
                    setRenaming({ id: p.snapshotId, label: p.label ?? '' })
                  }
                >
                  Rename
                </Button>
              )}
              <Button onClick={() => setConfirm({ kind: 'delete', pin: p })}>
                Delete
              </Button>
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
          <Button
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
          </Button>
          <Button onClick={() => setConfirm(undefined)}>Cancel</Button>
        </div>
      )}
      {notice && <p role="status">{notice}</p>}
      {action.error && <p role="alert">{problem(action.error)}</p>}
    </section>
  )
}
