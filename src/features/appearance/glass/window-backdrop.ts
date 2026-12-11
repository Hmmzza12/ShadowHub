import { windowIpc } from '@/lib/window-ipc'

/**
 * Whether this window was last told to show a Windows backdrop (Acrylic or Mica). It is kept outside the
 * Glass backdrops because they come and go: the desktop's leaves and Shadow Mode's arrives, and the one
 * that arrives has never asked for anything, so with a memory of its own it never turned the backdrop off,
 * and Shadow Mode stayed see-through (D93).
 */
let asked = false

/**
 * Tells Windows to show the backdrop, or to stop. Nothing is sent to turn off what was never turned on.
 * Answers whether the backdrop is on now.
 */
export async function setWindowBackdrop(
  on: boolean,
  strength: 'calm' | 'strong',
): Promise<boolean> {
  if (!on && !asked) return false
  asked = on
  return windowIpc.setBackdrop(on, strength)
}

/**
 * Shadow Mode is never see-through: whatever the desktop had asked of Windows is taken away. Asked every time
 * Shadow Mode opens, whatever this page remembers: a reloaded page forgets, and the effect stays on.
 */
export function clearWindowBackdrop() {
  asked = false
  void windowIpc.setBackdrop(false, 'calm').catch(() => false)
}

/** For tests: forget what was asked. */
export function resetWindowBackdrop() {
  asked = false
}
