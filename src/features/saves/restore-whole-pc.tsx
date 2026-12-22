import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Button } from '@/components/feedback/button'
import { cloudIpc, cloudError } from '@/lib/cloud-ipc'
import {
  saveIpc as ipc,
  saveError,
  type RestoreBatch,
  type RestorePreviewItem,
} from '@/lib/save-ipc'

const when = (ms: number) => new Date(ms).toLocaleString()
const games = (n: number) => `${n} ${n === 1 ? 'game' : 'games'}`
// F31: a game can have several save profiles. Count games while each game has
// one; otherwise count save profiles, so the numbers match the list.
const perGame = (rows: { gameTitle: string }[]) =>
  new Set(rows.map((r) => r.gameTitle)).size === rows.length
function unitOf(rows: { gameTitle: string }[]) {
  const each = perGame(rows)
  return (n: number) =>
    each ? games(n) : `${n} save ${n === 1 ? 'profile' : 'profiles'}`
}
function problem(error: unknown) {
  return /^(cloud|auth|identity|billing|device)_/.test(String(error))
    ? cloudError(error)
    : saveError(error)
}
function line(i: RestorePreviewItem) {
  const name = `${i.gameTitle} (${i.profileName})`
  switch (i.change) {
    case 'change': {
      // F36: with unsaved changes, the save on disk is newer than any version.
      const current = !i.currentAt
        ? 'current save'
        : i.liveChanged
          ? `current save (changed since ${when(i.currentAt)})`
          : `current from ${when(i.currentAt)}`
      return `${name}: will change, ${current} → version from ${when(i.targetAt ?? 0)}`
    }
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
  const unit = unitOf(b.items)
  const units = perGame(b.items) ? 'games' : 'save profiles'
  if (b.state === 'completed' && b.kind === 'undo')
    return `Undone: ${unit(restored)} ${
      restored === 1 ? 'is back as it was' : 'are back as they were'
    } before the restore.`
  if (b.state === 'completed')
    return `Restored ${unit(restored)} to ${when(b.targetAt)}. You can undo this restore.`
  if (b.state === 'rolled_back')
    return `${
      failed ? `${failed.gameTitle} (${failed.profileName})` : 'A game'
    } could not be restored. ${saveError(
      failed?.errorCode ?? b.errorCode,
    )} The ${units} already restored were put back as they were.`
  if (b.state === 'interrupted')
    return `The restore stopped part-way and could not put everything back. Use "Undo this restore" for the ${units} already restored.`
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

type Source = 'newest' | 'date' | 'latest' | 'cloud'

/**
 * Restore this PC (Batch F3): Source → Review → Restore. Free from this PC's own history (D16);
 * Cloud Plus adds the Cloud history. A safety copy of every game that changes is made first,
 * conflicts and running games are skipped, and the whole restore can be undone.
 */
export function RestoreWholePc() {
  const client = useQueryClient()
  const [source, setSource] = useState<Source>('newest')
  const [date, setDate] = useState('')
  const [confirming, setConfirming] = useState(false)
  const [notice, setNotice] = useState('')
  const [reviewedAt, setReviewedAt] = useState<number | null>(null)
  const status = useQuery({
    queryKey: ['cloud', 'status'],
    queryFn: cloudIpc.status,
    retry: false,
  })
  const plus = status.data?.level === 'plus'
  const paid = plus || status.data?.level === 'cloud'
  // Cloud's newest saves are part of Cloud; Cloud history at a date is Plus (D16).
  const latest = paid && source === 'latest'
  const cloud = latest || (plus && source === 'cloud')
  const dated = source === 'date' || source === 'cloud'
  const chosenAt = !dated ? null : date ? new Date(date).getTime() : Number.NaN
  const batches = useQuery({
    queryKey: ['saves', 'restore-batches'],
    queryFn: ipc.restoreBatches,
    retry: false,
  })
  const preview = useMutation({
    mutationFn: async (at: number) => {
      setReviewedAt(at)
      return cloud
        ? cloudIpc.restoreAtPreview(at, latest)
        : { items: await ipc.restoreAtPreview(at), notOnThisPc: 0 }
    },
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
    mutationFn: (at: number) =>
      cloud ? cloudIpc.restoreAt(at, latest) : ipc.restoreAt(at),
    onSuccess: done,
  })
  const undo = useMutation({
    mutationFn: (batch: string) => ipc.undoRestoreBatch(batch),
    onSuccess: done,
  })
  const items = preview.data?.items ?? []
  const unit = unitOf(items)
  const units = perGame(items) ? 'games' : 'save profiles'
  const changing = items.filter(
    (i) => i.change === 'change' || i.change === 'running',
  ).length
  const busy = preview.isPending || apply.isPending || undo.isPending
  const error = preview.error ?? apply.error ?? undo.error
  const step = confirming ? 3 : preview.data ? 2 : 1
  const pick = (next: Source) => {
    setSource(next)
    preview.reset()
  }
  const options: [Source, string, string, boolean][] = [
    [
      'newest',
      'This PC’s backups',
      'Free. The newest copy of every game on this PC.',
      true,
    ],
    [
      'date',
      'This PC’s backups as of a date…',
      'Free. Pick a day; each game goes back to its newest copy before it.',
      true,
    ],
    [
      'latest',
      'Cloud · newest saves',
      paid
        ? 'Every game’s newest Cloud save, from any of your PCs.'
        : __BETA__
          ? 'Cloud arrives after the beta.'
          : 'Needs Cloud: the newest save of every game, from any of your PCs.',
      paid,
    ],
    [
      'cloud',
      'Cloud · as of a date…',
      plus
        ? 'Your Cloud history, including versions from your other PCs.'
        : __BETA__
          ? 'Cloud arrives after the beta.'
          : 'Needs Cloud Plus: your Cloud history and your other PCs’ versions.',
      plus,
    ],
  ]
  return (
    <section className="sh-rpc" aria-label="Restore this PC">
      <ol className="sh-steps" aria-label="Steps">
        {['Source', 'Review', 'Restore'].map((name, index) => (
          <li
            key={name}
            className={
              index + 1 === step
                ? 'sh-steps__on'
                : index + 1 < step
                  ? 'sh-steps__done'
                  : undefined
            }
            aria-current={index + 1 === step ? 'step' : undefined}
          >
            {index + 1} · {name}
          </li>
        ))}
      </ol>

      <h2 className="sh-set-sec__label">Restore from</h2>
      <div className="sh-set-grp" role="radiogroup" aria-label="Restore from">
        {options.map(([id, title, text, enabled]) => (
          <label
            key={id}
            className={`sh-radio${source === id ? ' sh-radio--on' : ''}${enabled ? '' : ' sh-radio--off'}`}
          >
            <input
              type="radio"
              name="restore-source"
              className="sr-only"
              checked={source === id}
              disabled={!enabled || busy}
              onChange={() => pick(id)}
            />
            <span className="sh-radio__o" aria-hidden="true" />
            <span className="sh-radio__text">
              <span className="sh-radio__t">{title}</span>
              <span className="sh-radio__d">{text}</span>
            </span>
          </label>
        ))}
      </div>
      {dated ? (
        <label className="sh-rpc__date">
          Date and time{' '}
          <input
            type="datetime-local"
            className="sh-input"
            value={date}
            onChange={(e) => {
              setDate(e.target.value)
              preview.reset()
            }}
          />
        </label>
      ) : null}
      <div className="sh-set-actions">
        <Button
          variant="primary"
          busy={preview.isPending}
          busyLabel="Checking…"
          disabled={busy || (dated && !date)}
          onClick={() => preview.mutate(chosenAt ?? Date.now())}
        >
          Review
        </Button>
      </div>

      {preview.data ? (
        <>
          <h2 className="sh-set-sec__label sh-rpc__what">
            What changes · {unit(items.length)}
          </h2>
          <ul className="sh-set-grp sh-rpc__list" aria-label="Restore preview">
            {items.map((i) => (
              <li key={i.profileId}>{line(i)}</li>
            ))}
          </ul>
          {preview.data.notOnThisPc > 0 && (
            <p className="sh-set-note">
              {games(preview.data.notOnThisPc)} with Cloud saves{' '}
              {preview.data.notOnThisPc === 1 ? 'is' : 'are'} not on this PC and
              will be skipped.
            </p>
          )}
          <p className="sh-set-note">
            {unit(changing)} will change; {unit(items.length - changing)}{' '}
            unchanged.
          </p>
          {changing > 0 && !confirming && (
            <div className="sh-set-actions">
              <Button variant="ghost" onClick={() => preview.reset()}>
                Back
              </Button>
              <Button
                variant="primary"
                disabled={busy}
                onClick={() => setConfirming(true)}
              >
                Restore {unit(changing)}…
              </Button>
            </div>
          )}
          {confirming && reviewedAt !== null && (
            <div
              className="sh-alert sh-alert--warning"
              role="alertdialog"
              aria-label="Confirm whole-PC restore"
            >
              <span>
                A safety copy of every game that changes is made first. If
                anything fails, the {units} already restored are put back. You
                can undo the whole restore afterwards.
              </span>
              <span className="sh-alert__actions">
                <Button
                  variant="ghost"
                  data-safe-choice
                  onClick={() => setConfirming(false)}
                >
                  Cancel
                </Button>
                <Button
                  variant="primary"
                  busy={apply.isPending}
                  busyLabel="Restoring…"
                  onClick={() => apply.mutate(reviewedAt)}
                >
                  Restore now
                </Button>
              </span>
            </div>
          )}
        </>
      ) : null}
      {notice && (
        <p className="sh-set-note" role="status">
          {notice}
        </p>
      )}
      {error && (
        <p className="sh-set-error" role="alert">
          {problem(error)}
        </p>
      )}
      {!!batches.data?.length && (
        <>
          <h2 className="sh-set-sec__label sh-rpc__what">Recent restores</h2>
          <ul
            className="sh-set-grp sh-rpc__list"
            aria-label="Recent whole-PC restores"
          >
            {batches.data.map((b) => (
              <li key={b.id}>
                <span>
                  {when(b.createdAt)}:{' '}
                  {b.kind === 'undo'
                    ? 'Undo'
                    : `Restore to ${when(b.targetAt)}`}
                  , {unitOf(b.items)(b.items.length)}, {stateLabel[b.state]}
                </span>
                {b.canUndo && (
                  <Button
                    variant="secondary"
                    disabled={busy}
                    onClick={() => undo.mutate(b.id)}
                  >
                    Undo this restore
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  )
}
