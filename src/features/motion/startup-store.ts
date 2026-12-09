/**
 * D66 (part 4): whether the short logo plays when the app starts must be known before the first paint,
 * so the last known settings are kept in this window's storage (the real ones live in the database
 * and are mirrored here whenever they are loaded or changed).
 */
const KEY = 'sh-startup'

export interface StartupGate {
  /** Settings › Appearance › Start-up animation. */
  on: boolean
  performance: boolean
  reduceMotion: boolean
  /** Reduce motion "Off": Windows' own preference is not followed. */
  ignoreSystem: boolean
}

export function rememberStartup(gate: StartupGate) {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(gate))
  } catch {
    // Storage may be unavailable; the next start then uses the defaults.
  }
}

/** On by default; absent with reduced motion, performance mode, or when it was turned off. */
export function startupWanted(): boolean {
  let gate: Partial<StartupGate>
  try {
    gate = JSON.parse(
      window.localStorage.getItem(KEY) ?? '{}',
    ) as Partial<StartupGate>
  } catch {
    gate = {}
  }
  if (
    gate.on === false ||
    gate.performance === true ||
    gate.reduceMotion === true
  )
    return false
  const windowsReduces =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  // D70: Reduce motion is Off by default, so only a stored "Follow Windows" lets Windows decide.
  return !(windowsReduces && gate.ignoreSystem === false)
}

let decided: boolean | null = null
let started = false

/** Decided once for this window: the welcome has its own, longer logo and a fresh start shows that. */
export function decideStartup() {
  if (decided === null)
    decided = startupWanted() && !window.location.hash.startsWith('#/welcome')
  return decided
}

/** True the first time it is asked, so a double effect (strict mode) plays the logo once. */
export function claimStartup() {
  if (started) return false
  started = true
  return true
}

/** For tests: forget that this window has started. */
export function resetStartup() {
  decided = null
  started = false
}
