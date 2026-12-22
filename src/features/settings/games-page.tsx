import { useQuery, useQueryClient } from '@tanstack/react-query'
import { progressIpc } from '@/lib/progress-ipc'
import {
  Segmented,
  SettingRow,
  SettingsSection,
  Toggle,
} from './settings-controls'
import { useUiPreferences } from './ui-preferences'

const WINDOW = [
  ['stay', 'Stay open'],
  ['minimize', 'Minimize'],
] as const

/** Games & launching (Batch E4): D39 window behaviour, the first launch of a game and the F11 shortcut. */
export function GamesPage() {
  const ui = useUiPreferences()
  const client = useQueryClient()
  const firstPlay = useQuery({
    queryKey: ['progress', 'first-play'],
    queryFn: progressIpc.firstPlay,
    retry: false,
  })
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
          title="First launch"
          description="The first time you play a game it moves to Playing in your library."
        >
          <Toggle
            label="First launch moves a game to Playing"
            checked={firstPlay.data ?? true}
            onChange={(on) =>
              void progressIpc.setFirstPlay(on).then(() =>
                client.invalidateQueries({
                  queryKey: ['progress', 'first-play'],
                }),
              )
            }
          />
        </SettingRow>
      </SettingsSection>
      {ui.saveError ? (
        <p className="sh-set-error" role="alert">
          {ui.saveError}
        </p>
      ) : null}

      <SettingsSection title="Starting SHADOW HUB">
        <SettingRow
          title="Switch between desktop and Shadow Mode"
          description="Keyboard shortcut."
        >
          <kbd className="sh-set-key">F11</kbd>
        </SettingRow>
      </SettingsSection>
    </>
  )
}
