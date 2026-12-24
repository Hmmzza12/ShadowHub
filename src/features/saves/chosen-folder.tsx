import { Button } from '@/components/feedback/button'
import { ModalDialog } from '@/components/feedback/modal-dialog'
import { Icon } from '@/components/icons'
import { formatBytes } from '@/lib/format-bytes'
import { plainPath } from '@/lib/save-ipc'
import type { ChosenFolder } from './folder-check'
import './chosen-folder.css'

/** The path of a folder in a question, on lines of its own. */
export function AskedPath({ path }: { path: string }) {
  return <p className="sh-chosen__path">{plainPath(path)}</p>
}

/** What is in the folder right now, so a wrong one is noticed before it is approved. */
export function FolderHolds({ folder }: { folder: ChosenFolder }) {
  if (!folder.holds) return null
  const { fileCount, bytes } = folder.holds
  return (
    <p className="sh-chosen__holds">
      {fileCount
        ? `${fileCount.toLocaleString()} ${fileCount === 1 ? 'file' : 'files'} in it now · ${formatBytes(bytes)}`
        : 'It is empty right now. Saves are backed up when the game puts them there.'}
    </p>
  )
}

/** Why a folder can't be used, as an error. */
export function FolderRefusal({ reason }: { reason: string }) {
  return (
    <div className="sh-chosen__refused" role="alert">
      <Icon name="info" />
      <span>{reason}</span>
    </div>
  )
}

/** Shown instead of the approval when the folder that was chosen can't be used. */
export function RefusedFolder({
  folder,
  choosing,
  onAgain,
  onCancel,
}: {
  folder: ChosenFolder
  choosing: boolean
  onAgain: () => void
  onCancel: () => void
}) {
  return (
    <ModalDialog
      open
      title="This folder can’t be used"
      onCancel={onCancel}
      actions={
        <>
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Button
            variant="primary"
            data-safe-choice
            busy={choosing}
            busyLabel="Choosing…"
            onClick={onAgain}
          >
            Choose another folder
          </Button>
        </>
      }
    >
      <div className="sh-chosen">
        <AskedPath path={folder.path} />
        <FolderRefusal reason={folder.refused ?? ''} />
      </div>
    </ModalDialog>
  )
}
