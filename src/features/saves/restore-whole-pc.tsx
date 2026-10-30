import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { cloudIpc, cloudError } from '@/lib/cloud-ipc'
import {
  saveIpc as ipc,
  saveError,
  type RestoreBatch,
  type RestorePreviewItem,
} from '@/lib/save-ipc'

const when = (ms: number) => new Date(ms).toLocaleString()
const games = (n: number) => `${n} ${n === 1 ? 'game' : 'games'}`
function problem(error: unknown) {
  return String(error).startsWith('save_')
    ? saveError(error)
    : cloudError(error)
}
function line(i: RestorePreviewItem) {
  const name = `${i.gameTitle} (${i.profileName})`
  switch (i.change) {
    case 'change':
      return `${name}: will change, ${
        i.currentAt ? `current from ${when(i.currentAt)}` : 'current save'
      } → version from ${when(i.targetAt ?? 0)}`
    case 'same':
      return `${name}: already the same`
    case 'no_version':
      return `${name}: no version before that date`
    case 'running':
      return `${name}: the game is running, close it first`
  }
}
function batchMessage(b: RestoreBatch) {
  const restored = b.items.filter((i) => i.state === 'restored').length
  const failed = b.items.find((i) => i.state === 'failed')
  if (b.state === 'completed' && b.kind === 'undo')
    return `Undone: ${games(restored)} ${restored === 1 ? 'is' : 'are'} back as they were before the restore.`
  if (b.state === 'completed')
    return `Restored ${games(restored)} to ${when(b.targetAt)}. You can undo this restore.`
  if (b.state === 'rolled_back')
    return `${failed?.gameTitle ?? 'A game'} could not be restored (${saveError(
      failed?.errorCode ?? b.errorCode,
    )}). The games already restored were put back, so nothing was left half-restored.`
  if (b.state === 'interrupted')
    return 'The restore stopped part-way and could not put everything back. Use "Undo this restore" for the games already restored.'
  return 'Nothing was restored. A safety copy of the current saves could not be made.'
}
const stateLabel: Record<RestoreBatch['state'], string> = {
  preparing: 'in progress',
  applying: 'in progress',
  completed: 'done',
  rolled_back: 'put back after a failure',
  undone: 'undone',
  interrupted: 'stopped part-way',
  failed: 'nothing changed',
}

/** Whole PC at a date (Step 3B): free from this PC's own history (D16). */
export function RestoreWholePc() {
  const client = useQueryClient()
  const [date, setDate] = useState('')
  const [withCloud, setWithCloud] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [notice, setNotice] = useState('')
  const status = useQuery({
    queryKey: ['cloud', 'status'],
    queryFn: cloudIpc.status,
    retry: false,
  })
  const plus = status.data?.level === 'plus'
  const cloud = plus && withCloud
  const at = date ? new Date(date).getTime() : Number.NaN
  const batches = useQuery({
    queryKey: ['saves', 'restore-batches'],
    queryFn: ipc.restoreBatches,
    retry: false,
  })
  const preview = useMutation({
    mutationFn: async () =>
      cloud
        ? cloudIpc.restoreAtPreview(at)
        : { items: await ipc.restoreAtPreview(at), notOnThisPc: 0 },
    onMutate: () => {
      setConfirming(false)
      setNotice('')
    },
  })
  const done = async (batch: RestoreBatch) => {
    setNotice(batchMessage(batch))
    setConfirming(false)
    preview.reset()
    await client.invalidateQueries({ queryKey: ['saves'] })
  }
  const apply = useMutation({
    mutationFn: () => (cloud ? cloudIpc.restoreAt(at) : ipc.restoreAt(at)),
    onSuccess: done,
  })
  const undo = useMutation({
    mutationFn: (batch: string) => ipc.undoRestoreBatch(batch),
    onSuccess: done,
  })
  const items = preview.data?.items ?? []
  const changing = items.filter(
    (i) => i.change === 'change' || i.change === 'running',
  ).length
  const busy = preview.isPending || apply.isPending || undo.isPending
  const error = preview.error ?? apply.error ?? undo.error
  return (
    <section className="settings-panel" aria-label="Restore whole PC to a date">
      <h3>Restore whole PC to a date</h3>
      <p>
        Puts every game's saves on this PC back to how they were at a date and
        time. Free with the history on this PC
        {plus
          ? '; Cloud Plus adds your Cloud history and versions from your other PCs.'
          : '.'}
      </p>
      <label>
        Date and time{' '}
        <input
          type="datetime-local"
          value={date}
          onChange={(e) => {
            setDate(e.target.value)
            preview.reset()
          }}
        />
      </label>
      {plus && (
        <label>
          <input
            type="checkbox"
            checked={withCloud}
            onChange={(e) => {
              setWithCloud(e.target.checked)
              preview.reset()
            }}
          />{' '}
          Include Cloud history (Plus)
        </label>
      )}
      <button
        type="button"
        disabled={!date || busy}
        onClick={() => preview.mutate()}
      >
        Preview
      </button>
      {preview.data && (
        <>
          <ul aria-label="Restore preview">
            {items.map((i) => (
              <li key={i.profileId}>{line(i)}</li>
            ))}
          </ul>
          {preview.data.notOnThisPc > 0 && (
            <p>
              {games(preview.data.notOnThisPc)} with Cloud saves{' '}
              {preview.data.notOnThisPc === 1 ? 'is' : 'are'} not on this PC and
              will be skipped.
            </p>
          )}
          <p>
            {games(changing)} will change; {games(items.length - changing)}{' '}
            unchanged.
          </p>
          {changing > 0 && !confirming && (
            <button
              type="button"
              disabled={busy}
              onClick={() => setConfirming(true)}
            >
              Restore {games(changing)}…
            </button>
          )}
          {confirming && (
            <div role="alertdialog" aria-label="Confirm whole-PC restore">
              <p>
                A safety copy of every game that changes is made first. If
                anything fails, the games already restored are put back. You can
                undo the whole restore afterwards.
              </p>
              <button
                type="button"
                disabled={busy}
                onClick={() => apply.mutate()}
              >
                {apply.isPending ? 'Restoring…' : 'Restore now'}
              </button>
              <button type="button" onClick={() => setConfirming(false)}>
                Cancel
              </button>
            </div>
          )}
        </>
      )}
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert">{problem(error)}</p>}
      {!!batches.data?.length && (
        <ul aria-label="Recent whole-PC restores">
          {batches.data.map((b) => (
            <li key={b.id}>
              {when(b.createdAt)}:{' '}
              {b.kind === 'undo' ? 'Undo' : `Restore to ${when(b.targetAt)}`},{' '}
              {games(b.items.length)}, {stateLabel[b.state]}
              {b.canUndo && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => undo.mutate(b.id)}
                >
                  Undo this restore
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
