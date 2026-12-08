const KEY = 'sh-shadow-mode-seen'

/**
 * D69: the first time Shadow Mode is shown (the onboarding question, the title-bar tooltip) it says
 * what it is: "the big-screen mode for your TV and controller". After the person has used it once
 * the tooltip is just its name.
 */
export function shadowModeSeen() {
  try {
    return window.localStorage.getItem(KEY) === '1'
  } catch {
    return false
  }
}

export function markShadowModeSeen() {
  try {
    window.localStorage.setItem(KEY, '1')
  } catch {
    // Storage may be unavailable; the tooltip then keeps its longer words.
  }
}
