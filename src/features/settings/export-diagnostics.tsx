import { useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { Button } from '@/components/feedback/button'
import { ModalDialog } from '@/components/feedback/modal-dialog'
import { formatBytes } from '@/features/details/details-data'
import { diagnosticIpc, type DiagnosticsExport } from '@/lib/ipc'

/**
 * Export diagnostics: the page builds the zip first and lists every file in it; "Save zip…" saves
 * exactly that list (Windows' Save dialog, so the page never names a path).
 */
export function ExportDiagnostics() {
  const [ready, setReady] = useState<DiagnosticsExport | null>(null)
  const [saved, setSaved] = useState(false)
  const prepare = useMutation({
    mutationFn: diagnosticIpc.prepareExport,
    onSuccess: (list) => {
      setSaved(false)
      setReady(list)
    },
  })
  const save = useMutation({
    mutationFn: (id: string) => diagnosticIpc.saveExport(id),
    onSuccess: (done) => {
      if (done) {
        setSaved(true)
        setReady(null)
      }
    },
  })
  const error = prepare.error ?? save.error
  return (
    <>
      <Button
        variant="secondary"
        busy={prepare.isPending}
        busyLabel="Preparing…"
        onClick={() => prepare.mutate()}
      >
        Export…
      </Button>
      {saved ? (
        <span className="sh-set-note" role="status">
          Saved. Send that file with your message.
        </span>
      ) : null}
      {error ? (
        <p className="sh-set-error" role="alert">
          {typeof error === 'string' && error
            ? error
            : 'The diagnostics could not be prepared.'}
        </p>
      ) : null}
      {ready ? (
        <ModalDialog
          open
          title="Save diagnostics"
          description="This zip is what you can send. It has only the files below: no saves, accounts, tokens, keys or emails."
          onCancel={() => setReady(null)}
          actions={
            <>
              <Button
                variant="ghost"
                data-safe-choice
                onClick={() => setReady(null)}
              >
                Cancel
              </Button>
              <Button
                variant="primary"
                busy={save.isPending}
                busyLabel="Saving…"
                onClick={() => save.mutate(ready.id)}
              >
                Save zip…
              </Button>
            </>
          }
        >
          <ul className="sh-set-list" aria-label="Files in the zip">
            {ready.files.map((file) => (
              <li key={file.name}>
                <span>
                  <b>{file.name}</b>
                  <br />
                  <span className="sh-set-note">{file.what}</span>
                </span>
                <span className="sh-set-note">{formatBytes(file.bytes)}</span>
              </li>
            ))}
          </ul>
        </ModalDialog>
      ) : null}
    </>
  )
}
