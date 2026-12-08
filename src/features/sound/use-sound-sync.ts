import { useEffect } from 'react'
import { setMotionConditions } from '@/features/motion/motion'
import { useUiPreferencesQuery } from '@/features/settings/ui-preferences'
import { useRunningGame } from '@/features/shell/shell-data'
import { defaultUiPreferences } from '@/lib/ui-ipc'
import { armSound, setSoundSettings, setSoundSituation } from './engine'

/**
 * Feeds the sound engine (D67) and the motion guard (D66) what they need to know: the saved sound
 * settings, whether Shadow Mode is on show, and whether a game is running. A game running makes
 * every motion moment instant and every sound silent. Mounted once, at the root of the app.
 */
export function useSoundSync(shadowMode: boolean) {
  const ui = useUiPreferencesQuery().data ?? defaultUiPreferences
  const running = useRunningGame() !== null
  useEffect(() => armSound(), [])
  useEffect(() => {
    setSoundSettings({
      enabled: ui.soundEnabled,
      volume: ui.soundVolume,
      where: ui.soundWhere,
    })
  }, [ui.soundEnabled, ui.soundVolume, ui.soundWhere])
  useEffect(() => {
    setSoundSituation({ shadowMode, gameRunning: running })
    setMotionConditions({ gameRunning: running })
  }, [shadowMode, running])
}
