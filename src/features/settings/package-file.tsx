import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/feedback/button'
import { onFileDrop } from '@/lib/file-drop'
import { cn } from '@/lib/utils'

/** The file's own name, from its full path. */
function fileName(path: string) {
  return path.split(/[\\/]/).pop() ?? path
}

/**
 * Settings › Extensions and Achievement rule packs: one package file, dropped on the window or chosen in
 * Windows' Open dialog, then installed with a button. Nothing is installed by dropping a file.
 */
export function PackageFile({
  extension,
  help,
  pick,
  install,
  onInstalled,
}: {
  /** ".shadowext" or ".shadowpack". */
  extension: string
  help: string
  pick: () => Promise<string | null>
  install: (path: string) => Promise<void>
  onInstalled: (name: string) => void
}) {
  const [path, setPath] = useState<string | null>(null)
  const [over, setOver] = useState(false)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const locked = useRef(false)
  useEffect(() => {
    locked.current = busy
  }, [busy])
  useEffect(
    () =>
      onFileDrop({
        over: setOver,
        drop: (paths) => {
          if (locked.current) return
          const [first] = paths
          if (
            paths.length !== 1 ||
            !first?.toLowerCase().endsWith(extension.toLowerCase())
          ) {
            setProblem(`Drop one ${extension} file.`)
            return
          }
          setProblem('')
          setPath(first)
        },
      }),
    [extension],
  )
  const choose = () => {
    setProblem('')
    pick()
      .then((picked) => {
        if (picked) setPath(picked)
      })
      .catch(() => setProblem('The Open dialog could not be shown.'))
  }
  const run = () => {
    if (!path) return
    setBusy(true)
    setProblem('')
    install(path)
      .then(() => {
        setPath(null)
        onInstalled(fileName(path))
      })
      .catch((error: unknown) =>
        setProblem(
          `It could not be installed: ${String(error)}. Check the file and try again.`,
        ),
      )
      .finally(() => setBusy(false))
  }
  return (
    <>
      <div className={cn('sh-pack-file', over && 'sh-pack-file--over')}>
        {path ? (
          <>
            <b className="sh-pack-file__name">{fileName(path)}</b>
            <span className="sh-set-path">{path}</span>
            <span className="sh-set-buttons">
              <Button
                variant="primary"
                busy={busy}
                busyLabel="Checking…"
                onClick={run}
              >
                Check and install
              </Button>
              <Button
                variant="ghost"
                disabled={busy}
                onClick={() => {
                  setPath(null)
                  setProblem('')
                }}
              >
                Cancel
              </Button>
            </span>
          </>
        ) : (
          <>
            <b className="sh-pack-file__name">Drop a {extension} file here</b>
            <span>or</span>
            <Button onClick={choose}>Choose file…</Button>
          </>
        )}
      </div>
      {problem ? (
        <p className="sh-set-error" role="alert">
          {problem}
        </p>
      ) : null}
      <p className="sh-set-note">{help}</p>
    </>
  )
}
