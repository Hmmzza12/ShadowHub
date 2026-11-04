import { Button } from './button'
import { ModalDialog, type DialogSize } from './modal-dialog'
import './feedback.css'

/**
 * Save conflict UI (D34, Batch B), ready for the saves and Cloud panels (5.8). The version cards
 * are information only and show what the app actually knows: when it was saved, on which PC, its
 * size and its upload state. Nothing is deleted whichever choice is made.
 */

export interface SaveVersion {
  /** "This PC" or "Cloud". */
  source: string
  /** "Living room PC", or "From Desk PC" for the Cloud copy. */
  pcName: string
  /** Already formatted, for example "Saved today, 21:10". */
  savedLabel: string
  /** For example "12.4 MB". */
  sizeLabel: string
  /** For example "not uploaded yet" or "uploaded 15 min ago". */
  uploadLabel: string
}

export type ConflictChoice = 'keepBoth' | 'useCloud' | 'keepThisPc'

export function SaveConflictDialog({
  open,
  gameTitle,
  thisPc,
  cloud,
  onChoose,
  onDecideLater,
  busyChoice = null,
  blocked = false,
  size = 'desktop',
}: {
  open: boolean
  gameTitle: string
  thisPc: SaveVersion
  cloud: SaveVersion
  onChoose: (choice: ConflictChoice) => void
  onDecideLater: () => void
  /** The choice being applied right now. */
  busyChoice?: ConflictChoice | null
  /** True while a sync settles and no choice is safe yet; the buttons say "Checking…". */
  blocked?: boolean
  size?: DialogSize
}) {
  const working = blocked || busyChoice !== null
  const choice = (
    id: ConflictChoice,
    label: string,
    variant: 'secondary' | 'primary',
  ) => (
    <Button
      variant={variant}
      size={size}
      busy={blocked || busyChoice === id}
      aria-disabled={working || undefined}
      busyLabel={busyChoice === id ? 'Applying…' : 'Checking…'}
      onClick={() => onChoose(id)}
    >
      {label}
    </Button>
  )
  return (
    <ModalDialog
      open={open}
      title={`Two different saves for ${gameTitle}`}
      description="Both PCs played since the last sync. Pick which one to continue with. Nothing is deleted: the other version stays in history."
      onCancel={onDecideLater}
      size={size}
      layout="wide"
      actions={
        <>
          <Button
            variant="ghost"
            size={size}
            data-safe-choice
            onClick={onDecideLater}
          >
            Decide later
          </Button>
          {choice('keepBoth', 'Keep both versions', 'secondary')}
          {choice('useCloud', 'Use Cloud version', 'secondary')}
          {choice('keepThisPc', "Keep this PC's save", 'primary')}
        </>
      }
    >
      <ul className="sh-versions" aria-label="Versions">
        <VersionCard version={thisPc} />
        <VersionCard version={cloud} />
      </ul>
    </ModalDialog>
  )
}

function VersionCard({ version }: { version: SaveVersion }) {
  return (
    <li className="sh-version">
      <div className="sh-version__source">
        {version.source} · {version.pcName}
      </div>
      <div className="sh-version__saved">{version.savedLabel}</div>
      <div className="sh-version__meta">
        {version.sizeLabel} · {version.uploadLabel}
      </div>
    </li>
  )
}

/** Shown on the tile, the detail pane and the Saves card until the conflict is resolved. */
export function ConflictChip({ onResolve }: { onResolve: () => void }) {
  return (
    <button
      type="button"
      className="sh-chip sh-chip--problem"
      onClick={onResolve}
    >
      <span className="sh-dot sh-dot--problems" aria-hidden="true" />
      Save conflict · Resolve…
    </button>
  )
}

/** Asked before Play while a conflict is open (D34). Focus starts on "Resolve first". */
export function PlayConflictPrompt({
  open,
  gameTitle,
  onResolveFirst,
  onPlay,
  onCancel,
  size = 'desktop',
}: {
  open: boolean
  gameTitle: string
  onResolveFirst: () => void
  onPlay: () => void
  onCancel: () => void
  size?: DialogSize
}) {
  return (
    <ModalDialog
      open={open}
      title="Play with the save on this PC?"
      description={`${gameTitle} has a save conflict. You can resolve it first, or play now and decide later.`}
      onCancel={onCancel}
      size={size}
      layout={size === 'tv' ? 'default' : 'compact'}
      actions={
        <>
          <Button
            variant="ghost"
            size={size}
            data-safe-choice
            onClick={onResolveFirst}
          >
            Resolve first
          </Button>
          <Button variant="primary" size={size} onClick={onPlay}>
            <span aria-hidden="true">▶</span> Play with this PC&apos;s save
          </Button>
        </>
      }
    />
  )
}
