import { getMotionConditions } from '@/features/motion/motion'

type Strength = 'tick' | 'confirm' | 'warning'

const EFFECTS: Record<
  Strength,
  { duration: number; strongMagnitude: number; weakMagnitude: number }
> = {
  tick: { duration: 40, strongMagnitude: 0, weakMagnitude: 0.25 },
  confirm: { duration: 90, strongMagnitude: 0.3, weakMagnitude: 0.5 },
  warning: { duration: 160, strongMagnitude: 0.6, weakMagnitude: 0.3 },
}

interface Actuator {
  playEffect?: (type: string, params: object) => Promise<unknown>
}

/**
 * A short rumble on the pad in use. Xbox pads support it in WebView2; DualShock 4 and DualSense
 * may or may not, and anything unsupported is ignored silently. Never while a game runs, never in
 * performance mode, and only when the Controllers setting allows it.
 */
export function rumble(
  strength: Strength,
  options: { enabled: boolean; padIndex: number | null },
) {
  if (!options.enabled || options.padIndex === null) return false
  const { gameRunning, performanceMode } = getMotionConditions()
  if (gameRunning || performanceMode) return false
  try {
    const pad = navigator.getGamepads?.()[options.padIndex]
    const actuator = (pad as unknown as { vibrationActuator?: Actuator } | null)
      ?.vibrationActuator
    if (!actuator?.playEffect) return false
    void actuator.playEffect('dual-rumble', EFFECTS[strength]).catch(() => {})
    return true
  } catch {
    return false
  }
}

/** Set by the TV layout: the Controllers setting, the pad in use, and whether a game runs. */
let config: { enabled: boolean; padIndex: number | null } = {
  enabled: false,
  padIndex: null,
}
export function configureRumble(next: typeof config) {
  config = next
}
/** A rumble with the current TV configuration. */
export function pulse(strength: Strength) {
  return rumble(strength, config)
}
