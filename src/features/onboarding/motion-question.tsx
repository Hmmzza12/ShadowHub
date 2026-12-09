import { useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { Button } from '@/components/feedback/button'
import { useAppearance } from '@/features/appearance/appearance-context'
import { useWindowsAnimationsOff } from '@/features/motion/windows-animations'
import { SettingRow } from '@/features/settings/settings-controls'
import { useUiPreferences } from '@/features/settings/ui-preferences'
import { appearanceIpc } from '@/lib/appearance-ipc'
import {
  readMotionChoice,
  writeMotionChoice,
  type MotionChoice,
} from './welcome-motion'

/**
 * D70: SHADOW HUB's animations are on by default. If Windows has its animation effects off, the welcome
 * says so once and asks whether to keep them on: "Keep on" is Reduce motion: Off, "Reduce" is Reduce
 * motion: On. Either answer is saved as that setting and the question never comes back; Settings ›
 * Appearance can change it any time. With Windows' animations on nothing is asked.
 */
export function MotionQuestion() {
  const windowsOff = useWindowsAnimationsOff()
  const ui = useUiPreferences()
  const { appearance, replace } = useAppearance()
  const [choice, setChoice] = useState<MotionChoice | null>(readMotionChoice)
  const setReduceMotion = useMutation({
    mutationFn: (reduceMotion: boolean) =>
      appearanceIpc.update({
        themeId: appearance.resolvedThemeId,
        libraryLayout: appearance.libraryLayout,
        tileSize: appearance.tileSize,
        reduceMotion,
      }),
    onSuccess: replace,
  })
  if (choice === null && !windowsOff) return null

  const answer = (next: MotionChoice) => {
    const reduce = next === 'reduce'
    // "On" is the synced reduce-motion setting; "Off" is the PC's own ignore-Windows setting.
    if (reduce !== appearance.reduceMotion) setReduceMotion.mutate(reduce)
    ui.update({ motionIgnoreSystem: !reduce })
    writeMotionChoice(next)
    setChoice(next)
  }

  if (choice !== null)
    return (
      <SettingRow
        id="welcome-motion"
        title="Animations"
        description={
          <span role="status">
            {choice === 'keep' ? 'Kept on.' : 'Reduced.'} Change it any time in
            Settings › Appearance › Reduce motion.
          </span>
        }
      />
    )
  return (
    <SettingRow
      id="welcome-motion"
      title="Windows animations are off. Keep SHADOW HUB’s animations on?"
    >
      <span className="sh-set-buttons" role="group" aria-label="Animations">
        <Button variant="primary" onClick={() => answer('keep')}>
          Keep on
        </Button>
        <Button variant="secondary" onClick={() => answer('reduce')}>
          Reduce
        </Button>
      </span>
    </SettingRow>
  )
}
