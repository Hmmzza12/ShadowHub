import { useMutation } from '@tanstack/react-query'
import { Button } from '@/components/feedback/button'
import { diagnosticIpc } from '@/lib/ipc'
import { DiagnosticLogPanel } from './diagnostic-log-panel'
import { ExportDiagnostics } from './export-diagnostics'
import {
  LaterUpdate,
  Segmented,
  SettingRow,
  SettingsSection,
  Slider,
  Toggle,
} from './settings-controls'
import { useUiPreferences } from './ui-preferences'

/**
 * Sound (Batch E6, D2): choices are stored now; the sounds themselves come with the pre-launch
 * features (D36), so nothing plays yet and the sample says so.
 */
export function SoundPage() {
  const ui = useUiPreferences()
  const { soundEnabled, soundVolume, soundWhere } = ui.preferences
  return (
    <>
      <SettingsSection title="Interface sounds">
        <SettingRow
          id="sound-enabled"
          title="Play interface sounds"
          description="Focus moves, confirm, back and achievement unlocks."
        >
          <Toggle
            label="Play interface sounds"
            describedBy="sound-enabled-desc"
            checked={soundEnabled}
            onChange={(on) => ui.update({ soundEnabled: on })}
          />
        </SettingRow>
        <SettingRow title="Volume">
          <Slider
            label="Volume"
            value={soundVolume}
            min={0}
            max={100}
            step={5}
            format={(value) => `${value}%`}
            disabled={!soundEnabled}
            onChange={(value) => ui.update({ soundVolume: value })}
          />
        </SettingRow>
        <SettingRow
          title="Where sounds play"
          description="Desktop mode is silent by default."
        >
          <Segmented
            label="Where sounds play"
            value={soundWhere}
            options={[
              ['tv', 'Shadow Mode only'],
              ['everywhere', 'Everywhere'],
            ]}
            disabled={!soundEnabled}
            onChange={(value) => ui.update({ soundWhere: value })}
          />
        </SettingRow>
        <SettingRow
          title="While a game runs"
          description="SHADOW HUB never makes a sound over your game."
        >
          <span className="sh-later__now">Always muted</span>
        </SettingRow>
      </SettingsSection>
      {ui.saveError ? (
        <p className="sh-set-error" role="alert">
          {ui.saveError}
        </p>
      ) : null}
      <div className="sh-set-actions">
        <Button
          variant="secondary"
          disabled
          aria-describedby="sound-sample-why"
        >
          <span aria-hidden="true">▶</span> Play a sample
        </Button>
        <span className="sh-set-note" id="sound-sample-why">
          Sounds arrive in a later update. Your choices here are kept for then.
        </span>
      </div>
    </>
  )
}

/** Privacy & diagnostics (Batch E6): logs stay on this PC; export and crash reports come later. */
export function PrivacyPage() {
  const open = useMutation({ mutationFn: diagnosticIpc.openFolder })
  return (
    <>
      <SettingsSection title="Diagnostics">
        <SettingRow
          title="Logs"
          description="Kept on this PC, the newest 4 MB at most. Useful when something goes wrong."
        >
          <Button variant="secondary" onClick={() => open.mutate()}>
            Open logs folder
          </Button>
        </SettingRow>
        <SettingRow
          title="Export diagnostics"
          description="A zip you can send with a bug report: logs, versions and a few settings. You see the file list before you save it."
        >
          <ExportDiagnostics />
        </SettingRow>
        <SettingRow
          title="Send crash reports"
          description="Off by default. Only the error, never your files or game list."
        >
          <LaterUpdate now="Off" />
        </SettingRow>
      </SettingsSection>
      {open.error ? (
        <p className="sh-set-error" role="alert">
          {openError(open.error)}
        </p>
      ) : null}
      <SettingsSection title="Recent log entries" plain>
        <DiagnosticLogPanel />
      </SettingsSection>
    </>
  )
}

function openError(cause: unknown) {
  return typeof cause === 'string' && cause.length > 0
    ? cause
    : 'The logs folder could not be opened.'
}
