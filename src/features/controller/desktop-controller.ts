import { toasts } from '@/features/feedback/toast-queue'
import { playSound } from '@/features/sound/engine'

/**
 * The controller on the desktop does three things only: B acts like Esc, ≡ (Menu / Options)
 * switches to TV mode, and the first use in a session says so once. No other navigation.
 */

let announced = false

/** One toast per session, the first time a pad is used on the desktop. */
export function announceController() {
  if (announced) return
  announced = true
  playSound('connected')
  toasts.done({
    title: 'Controller connected',
    detail: 'Press ≡ to switch to Shadow Mode',
  })
}

/** For tests. */
export function resetControllerAnnouncement() {
  announced = false
}

/**
 * B on the desktop: close the topmost dialog the way Esc would, else send Esc to whatever has
 * focus (menus, the drawer pane, inline forms). Only one thing closes per press.
 */
export function desktopBack() {
  const focused = document.activeElement
  const open = Array.from(
    document.querySelectorAll<HTMLDialogElement>('dialog[open]'),
  )
  const top =
    (focused instanceof Element
      ? focused.closest<HTMLDialogElement>('dialog[open]')
      : null) ?? open.at(-1)
  if (top) {
    // Batch B dialogs carry a hidden cancel button for exactly this.
    const cancel = top.querySelector<HTMLElement>(':scope > [data-couch-back]')
    if (cancel) {
      cancel.click()
      return
    }
    if (top.dispatchEvent(new Event('cancel', { cancelable: true })))
      top.close()
    return
  }
  const target = focused instanceof HTMLElement ? focused : document.body
  target.dispatchEvent(
    new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    }),
  )
}
