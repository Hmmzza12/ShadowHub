import type { ReactNode } from 'react'
import { Button } from './button'
import { ModalDialog, type DialogSize } from './modal-dialog'

/**
 * Confirm dialog (Batch B). Focus starts on Cancel, the action button names the action (never
 * "OK"), Esc or B cancels. `danger` is for actions that can't be undone.
 */
export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  onConfirm,
  onCancel,
  tone = 'primary',
  cancelLabel = 'Cancel',
  busy = false,
  busyLabel,
  size = 'desktop',
}: {
  open: boolean
  title: string
  description: ReactNode
  confirmLabel: string
  onConfirm: () => void
  onCancel: () => void
  tone?: 'primary' | 'danger'
  cancelLabel?: string
  busy?: boolean
  busyLabel?: string
  size?: DialogSize
}) {
  return (
    <ModalDialog
      open={open}
      title={title}
      description={description}
      onCancel={onCancel}
      size={size}
      actions={
        <>
          <Button
            variant="ghost"
            size={size}
            data-safe-choice
            onClick={onCancel}
          >
            {cancelLabel}
          </Button>
          <Button
            variant={tone}
            size={size}
            busy={busy}
            busyLabel={busyLabel}
            onClick={onConfirm}
          >
            {confirmLabel}
          </Button>
        </>
      }
    />
  )
}
