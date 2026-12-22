import { Button } from '@/components/feedback/button'
import { playSound } from '@/features/sound/engine'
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
