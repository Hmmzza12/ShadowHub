import { useSyncExternalStore } from 'react'
import { getAnnouncements, subscribeAnnouncements } from './announce'

/** Renders the shared live regions once, at the app root. Messages come from `announce()`. */
export function LiveRegion() {
  const current = useSyncExternalStore(
    subscribeAnnouncements,
    getAnnouncements,
    getAnnouncements,
  )
  return (
    <div className="sr-only">
      <div aria-live="polite" aria-atomic="true">
        {current.polite ? (
          <p key={current.polite.id}>{current.polite.text}</p>
        ) : null}
      </div>
      <div aria-live="assertive" aria-atomic="true">
        {current.assertive ? (
          <p key={current.assertive.id}>{current.assertive.text}</p>
        ) : null}
      </div>
    </div>
  )
}
