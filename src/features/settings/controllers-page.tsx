import { useEffect, useState } from 'react'
import { useController } from '@/features/controller/controller-context'
import { padFamily, padName } from '@/features/controller/pad-info'
import type { HintStyle } from '@/lib/ui-ipc'
import { cn } from '@/lib/utils'
import {
  Segmented,
  SettingRow,
  SettingsSection,
  Slider,
  Toggle,
} from './settings-controls'
import { useUiPreferences } from './ui-preferences'

/** Standard-mapping button indices in the board's order (Batch E5), named per pad family. */
const BUTTONS: [index: number, xbox: string, playstation: string][] = [
  [4, 'LB', 'L1'],
  [5, 'RB', 'R1'],
  [6, 'LT', 'L2'],
  [7, 'RT', 'R2'],
  [0, 'A', '✕'],
  [1, 'B', '○'],
  [2, 'X', '□'],
  [3, 'Y', '△'],
  [9, '≡', 'Options'],
  [8, '⧉', 'Create'],
  [12, '↑', '↑'],
  [13, '↓', '↓'],
  [14, '←', '←'],
  [15, '→', '→'],
]

const HINTS: readonly (readonly [HintStyle, string])[] = [
  ['auto', 'Automatic'],
  ['xbox', 'Xbox letters'],
  ['playstation', 'PlayStation shapes'],
  ['keyboard', 'Keyboard keys'],
]

/** The buttons held down on the active pad, read every frame while this page is open. */
function usePressed(index: number | null) {
  const [pressed, setPressed] = useState<number[]>([])
  useEffect(() => {
    if (index === null) return
    let frame = 0
    let last = ''
    const read = () => {
      const pad = navigator.getGamepads?.()[index]
      const down = pad
        ? pad.buttons.flatMap((button, i) => (button.pressed ? [i] : []))
        : []
      const key = down.join(',')
      if (key !== last) {
        last = key
        setPressed(down)
      }
      frame = requestAnimationFrame(read)
    }
    frame = requestAnimationFrame(read)
    return () => cancelAnimationFrame(frame)
  }, [index])
  return pressed
}

/** Controllers (Batch E5): the detected pad with a live button test, hint style and feel. */
export function ControllersPage() {
  const { pads, active, settings, save, available } = useController()
  const ui = useUiPreferences()
  const pad = pads.find((candidate) => candidate.index === active)
  const pressed = usePressed(pad ? pad.index : null)
  const playstation = padFamily(pad) === 'playstation'
  const [error, setError] = useState<string | null>(null)
  const saveCouch = (changes: Partial<typeof settings>) => {
    setError(null)
    save({ ...settings, ...changes }).catch(() =>
      setError('That setting could not be saved. Try again.'),
    )
  }
  return (
    <>
      <SettingsSection title="Detected">
        {pad ? (
          <SettingRow
            stacked
            title={
              <span className="sh-set-state">
                {padName(pad) ?? 'Controller'}
                <span
                  className="sh-set-dot sh-set-dot--saves"
                  aria-hidden="true"
                />
                <span className="sh-set-row__desc">Connected</span>
              </span>
            }
            description="Press buttons to test them. Pressed buttons light up."
          >
            <div className="sh-set-pad" aria-label="Button test">
              {BUTTONS.map(([index, xbox, ps]) => {
                const down = pressed.includes(index)
                return (
                  <span
                    key={index}
                    className={cn('sh-set-pk', down && 'sh-set-pk--on')}
                  >
                    {playstation ? ps : xbox}
                    {down ? <span className="sr-only"> pressed</span> : null}
                  </span>
                )
              })}
            </div>
          </SettingRow>
        ) : (
          <SettingRow
            title="No controller in use"
            description={
              available
                ? 'Press any button on a controller to use it here. The keyboard always works.'
                : 'Controllers cannot be read in this window. The keyboard always works.'
            }
          />
        )}
      </SettingsSection>

      <SettingsSection title="Button hints">
        <SettingRow
          title="Show hints as"
          description="Automatic follows the controller you used last."
        >
          <Segmented
            label="Show hints as"
            value={ui.preferences.hintStyle}
            options={HINTS}
            onChange={(value) => ui.update({ hintStyle: value })}
          />
        </SettingRow>
      </SettingsSection>
      <p className="sh-set-note">
        PlayStation hints use plain ✕ ○ □ △ shapes we draw ourselves, never
        console logos.
      </p>

      <SettingsSection title="Feel">
        <SettingRow
          id="vibration"
          title="Vibration"
          description="A short buzz when an action needs your attention. Always off while a game runs and in performance mode."
        >
          <Toggle
            label="Vibration"
            describedBy="vibration-desc"
            checked={settings.rumble}
            onChange={(on) => saveCouch({ rumble: on })}
          />
        </SettingRow>
        <SettingRow
          title="Stick dead zone"
          description="Raise it if the focus drifts on its own."
        >
          <Slider
            label="Stick dead zone"
            value={Math.round(settings.deadzone * 100)}
            min={15}
            max={75}
            step={5}
            format={(value) => `${value}%`}
            onChange={(value) => saveCouch({ deadzone: value / 100 })}
          />
        </SettingRow>
        <SettingRow
          id="hold-power"
          title="Hold ≡ to open the power menu"
          description="Hold for one second, anywhere in TV mode. When off, the quick menu offers Power… instead."
        >
          <Toggle
            label="Hold ≡ to open the power menu"
            describedBy="hold-power-desc"
            checked={ui.preferences.holdPowerMenu}
            onChange={(on) => ui.update({ holdPowerMenu: on })}
          />
        </SettingRow>
      </SettingsSection>
      {error || ui.saveError ? (
        <p className="sh-set-error" role="alert">
          {error ?? ui.saveError}
        </p>
      ) : null}
    </>
  )
}
