/**
 * D70: the one question of the welcome about motion. It is only asked when Windows has its animation
 * effects turned off, once; the answer is the Reduce motion setting itself, and this only remembers that
 * it was answered so that the question never comes back (Back and Continue in the welcome included).
 */
const KEY = 'sh-welcome-motion'

export type MotionChoice = 'keep' | 'reduce'

export function readMotionChoice(): MotionChoice | null {
  try {
    const stored = window.localStorage.getItem(KEY)
    return stored === 'keep' || stored === 'reduce' ? stored : null
  } catch {
    return null
  }
}

export function writeMotionChoice(choice: MotionChoice) {
  try {
    window.localStorage.setItem(KEY, choice)
  } catch {
    // Storage may be unavailable; the question then shows again only if the welcome is repeated.
  }
}
