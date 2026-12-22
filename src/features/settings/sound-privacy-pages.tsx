import { useMutation } from '@tanstack/react-query'
import { Button } from '@/components/feedback/button'
import { playSound } from '@/features/sound/engine'
import { diagnosticIpc } from '@/lib/ipc'
import { DiagnosticLogPanel } from './diagnostic-log-panel'
import { ExportDiagnostics } from './export-diagnostics'
import {
  Segmented,
  SettingRow,
  SettingsSection,
  Slider,
  Toggle,
} from './settings-controls'
import { useUiPreferences } from './ui-preferences'

/**
 * Sound (D2, D67, D88): the sounds are SHADOW HUB's own, one small audio file played with Howler.js. On or Off, Volume (60% to begin
 * with) and Where: Shadow Mode only (to begin with) or Everywhere. Never while a game runs and never
 * while the app is in the background. "Play a sample" plays Shadow Mode's own sting.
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
          description="Moving between games, confirm, back, favorites, backups and achievement unlocks. Short, soft and made for SHADOW HUB, in one small file, so they add almost nothing to the app's size."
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
          description="SHADOW HUB never makes a sound over your game, or while it is in the background."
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
          disabled={!soundEnabled || soundVolume === 0}
          aria-describedby="sound-sample-why"
          onClick={() => playSound('shadowEnter', { sample: true })}
        >
          <span aria-hidden="true">▶</span> Play a sample
        </Button>
        <span className="sh-set-note" id="sound-sample-why">
          Plays Shadow Mode’s own sound at the volume above.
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
      <SettingsSection title="Achievement lists">
        <SettingRow
          title="Fetched from SHADOW HUB's server"
          description="Without a Steam key, a matched game's Steam app number and the app's language are sent to SHADOW HUB's server to fetch the game's public achievement list. The server sees your IP address and keeps only a hash of it for about a day. No account and no game names are sent."
        />
        <SettingRow
          title="RetroAchievements"
          description="Only when you connect it. SHADOW HUB then asks RetroAchievements for your progress with your own username and key, one game at a time: when you press Refresh on a game's achievements, and after you play an emulator game. RetroAchievements' list of games for a system is kept on this PC for a week. ROM files are matched on this PC: their hashes are compared with that list and are never sent."
        />
        <SettingRow
          title="RPCS3 trophies"
          description="Read from RPCS3's files on this PC only. Nothing is sent anywhere, and RPCS3's files are never changed."
        />
        <SettingRow
          title="Local achievement files"
          description="Local achievement files are read on this PC only. Nothing from them is uploaded."
        />
        <SettingRow
          title="Epic store search"
          description="“Search Epic’s store” opens Epic’s website in your browser with the game’s name. SHADOW HUB itself fetches nothing from Epic."
        />
      </SettingsSection>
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
