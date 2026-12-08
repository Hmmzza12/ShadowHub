import {
  LaterUpdate,
  Segmented,
  SettingRow,
  SettingsSection,
} from './settings-controls'
import { useUiPreferences } from './ui-preferences'

const WINDOW = [
  ['stay', 'Stay open'],
  ['minimize', 'Minimize'],
] as const

/** Games & launching (Batch E4): D39 window behaviour, start-up options and the close button. */
export function GamesPage() {
  const ui = useUiPreferences()
  return (
    <>
      <SettingsSection title="When a game starts">
        <SettingRow
          title="SHADOW HUB window"
          description="What the window does when a game launches."
        >
          <Segmented
            label="SHADOW HUB window when a game starts"
            value={ui.preferences.launchWindowDesktop}
            options={WINDOW}
            onChange={(value) => ui.update({ launchWindowDesktop: value })}
          />
        </SettingRow>
        <SettingRow
          title="In Shadow Mode"
          description="Shadow Mode minimizes by default so the game has the screen."
        >
          <Segmented
            label="In Shadow Mode when a game starts"
            value={ui.preferences.launchWindowTv}
            options={WINDOW}
            onChange={(value) => ui.update({ launchWindowTv: value })}
          />
        </SettingRow>
        <SettingRow
          title="While playing"
          description="Animations, artwork downloads and refreshes pause. Saves are backed up when the game closes."
        >
          <LaterUpdate />
        </SettingRow>
      </SettingsSection>
      {ui.saveError ? (
        <p className="sh-set-error" role="alert">
          {ui.saveError}
        </p>
      ) : null}

      <SettingsSection title="Starting SHADOW HUB">
        <SettingRow
          title="Start with Windows"
          description="Opens minimized in the notification area."
        >
          <LaterUpdate />
        </SettingRow>
        <SettingRow
          title="Open in Shadow Mode when a controller connects"
          description="Only when SHADOW HUB is already running."
        >
          <LaterUpdate />
        </SettingRow>
        <SettingRow
          title="Switch between desktop and Shadow Mode"
          description="Keyboard shortcut."
        >
          <kbd className="sh-set-key">F11</kbd>
        </SettingRow>
      </SettingsSection>

      <SettingsSection title="Close button">
        <SettingRow
          title="When you click ✕"
          description="SHADOW HUB closes. Keeping it running in the notification area comes in a later update."
        >
          <LaterUpdate now="Quit" />
        </SettingRow>
      </SettingsSection>
    </>
  )
}
