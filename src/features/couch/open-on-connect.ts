import { useEffect, useRef } from 'react'
import { listen } from '@tauri-apps/api/event'
import { playIpc } from '@/lib/ipc'

/** Windows and the page both report the same controller; within this long it is one connection. */
const SAME = 3000
/** The page reports every controller that was already there at the first press of a button. */
const FIRST_LOOK = 1000

const EDITABLE =
  'input:not([type="checkbox"],[type="radio"],[type="range"],[type="button"]),textarea,select,[contenteditable]:not([contenteditable="false"])'

/** Whether Shadow Mode would interrupt: another window in use, typing, a question or a menu open. */
function inTheWay() {
  return (
    !document.hasFocus() ||
    document.visibilityState === 'hidden' ||
    !!document.activeElement?.closest(EDITABLE) ||
    !!document.querySelector(
      'dialog[open],[role="dialog"],[role="alertdialog"],[role="menu"]',
    )
  )
}

/**
 * Opens Shadow Mode when a controller is connected, once for each connection: whoever leaves Shadow Mode stays on the
 * desktop until the next one. A controller that was there when the app started is not a connection.
 *
 * Windows says when one is connected (`shadow:controller`). The page's own event is only believed for one that comes
 * back after the page already knew its controllers (a wireless one that Windows never forgot).
 */
export function useOpenOnConnect(enabled: boolean, open: () => void) {
  const latest = useRef({ enabled, open })
  useEffect(() => {
    latest.current = { enabled, open }
  })
  useEffect(() => {
    let gone = false
    let stop: (() => void) | null = null
    let last = -Infinity
    let known = Infinity
    const connected = async () => {
      const now = performance.now()
      const again = now - last < SAME
      last = now
      if (again || !latest.current.enabled || inTheWay()) return
      // Asked now, not read from the last poll: a game may have been started a moment ago.
      const launches = await playIpc.statuses().catch(() => null)
      const free =
        launches !== null &&
        !launches.some((launch) =>
          ['launching', 'waiting', 'running'].includes(launch.state),
        )
      if (free && !gone && latest.current.enabled && !inTheWay())
        latest.current.open()
    }
    const page = () => {
      const now = performance.now()
      if (now - known > FIRST_LOOK) void connected()
      known = Math.min(known, now)
    }
    window.addEventListener('gamepadconnected', page)
    listen('shadow:controller', () => void connected())
      .then((unlisten) => {
        if (gone) unlisten()
        else stop = unlisten
      })
      .catch(() => undefined)
    return () => {
      gone = true
      window.removeEventListener('gamepadconnected', page)
      stop?.()
    }
  }, [])
}
