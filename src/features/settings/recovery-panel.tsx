import { type ChangeEvent, useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { recoveryIpc } from '@/lib/ipc'

export function RecoveryPanel() {
  const [snapshotJson, setSnapshotJson] = useState('')
  const [confirming, setConfirming] = useState(false)
  const preview = useMutation({
    mutationFn: (json: string) => recoveryIpc.previewSnapshot(json),
  })
  const restore = useMutation({
    mutationFn: () => recoveryIpc.restoreSnapshot(snapshotJson, true),
  })
  const exportSnapshot = useMutation({
    mutationFn: recoveryIpc.exportSnapshot,
    onSuccess: downloadSnapshot,
  })

  async function chooseFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    if (!file) return
    preview.reset()
    restore.reset()
    setConfirming(false)
    const json = await readFile(file)
    setSnapshotJson(json)
    preview.mutate(json)
  }

  return (
    <div className="recovery-controls">
      <p className="field-help">
        Exports contain library records only. Credentials and diagnostic logs
        remain on this machine.
      </p>
      <div className="form-actions">
        <button
          className="primary-action"
          type="button"
          disabled={exportSnapshot.isPending}
          onClick={() => exportSnapshot.mutate()}
        >
          {exportSnapshot.isPending ? 'Exporting…' : 'Export library'}
        </button>
        <label className="file-action" htmlFor="snapshot-file">
          Choose restore file
        </label>
        <input
          className="sr-only"
          id="snapshot-file"
          type="file"
          accept="application/json,.json"
          onChange={(event) => void chooseFile(event)}
        />
      </div>
      {exportSnapshot.isError ? (
        <p className="form-error" role="alert">
          Library export could not be created.
        </p>
      ) : null}
      {preview.isPending ? <p role="status">Validating snapshot…</p> : null}
      {preview.isError ? (
        <p className="form-error" role="alert">
          This snapshot is invalid or unsupported. Nothing was changed.
        </p>
      ) : null}
      {preview.data ? (
        <div className="restore-preview">
          <p>
            Valid v{preview.data.formatVersion} snapshot ·{' '}
            <strong>{preview.data.games.toLocaleString()} games</strong> ·{' '}
            {preview.data.sources.toLocaleString()} sources ·{' '}
            {preview.data.playSessions.toLocaleString()} play sessions
          </p>
          <p className="field-help">
            Restore replaces the current library after a restart. A separate
            recovery backup is created first. Saved credentials are not
            restored.
          </p>
          {!confirming && !restore.isSuccess ? (
            <button
              className="text-action danger"
              type="button"
              onClick={() => setConfirming(true)}
            >
              Review restore
            </button>
          ) : null}
          {confirming && !restore.isSuccess ? (
            <div role="group" aria-label="Confirm library restore">
              <p>
                Replace the current library with this validated snapshot on the
                next application start?
              </p>
              <div className="form-actions">
                <button
                  className="danger-action"
                  type="button"
                  disabled={restore.isPending}
                  onClick={() => restore.mutate()}
                >
                  {restore.isPending ? 'Preparing…' : 'Confirm restore'}
                </button>
                <button
                  className="text-action"
                  type="button"
                  disabled={restore.isPending}
                  onClick={() => setConfirming(false)}
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
      {restore.isError ? (
        <p className="form-error" role="alert">
          The library restore could not be prepared safely. The current library
          was preserved.
        </p>
      ) : null}
      {restore.data ? (
        <p className="form-success" role="status">
          Restore verified and backed up. Close and reopen SHADOW HUB to apply
          it. {restore.data.adjustedInstallations} installation paths were
          marked for rediscovery.
        </p>
      ) : null}
    </div>
  )
}

function readFile(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.addEventListener('load', () => resolve(String(reader.result ?? '')))
    reader.addEventListener('error', () => reject(reader.error))
    reader.readAsText(file)
  })
}

function downloadSnapshot(json: string) {
  const blob = new Blob([json], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = `shadow-hub-library-${new Date().toISOString().slice(0, 10)}.json`
  anchor.click()
  URL.revokeObjectURL(url)
}
