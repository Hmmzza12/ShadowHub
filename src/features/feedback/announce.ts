/**
 * One app-wide pair of live regions. Screens call `announce()` instead of rendering their own,
 * so screen readers hear each message once. Polite for completed actions and status; assertive
 * only for something that needs the user now. The regions use aria-live without a status/alert
 * role, so an empty shared region never counts as a second alert on the page.
 */

export type Politeness = 'polite' | 'assertive'

interface Message {
  id: number
  text: string
}

export type Announcements = Record<Politeness, Message | null>

let snapshot: Announcements = { polite: null, assertive: null }
let nextId = 1
const listeners = new Set<() => void>()

export function announce(text: string, politeness: Politeness = 'polite') {
  const trimmed = text.trim()
  if (!trimmed) return
  // A new id re-renders the node, so the same text is announced again.
  snapshot = { ...snapshot, [politeness]: { id: nextId++, text: trimmed } }
  for (const listener of listeners) listener()
}

/** Clears both regions; for tests and for leaving TV mode. */
export function clearAnnouncements() {
  snapshot = { polite: null, assertive: null }
  for (const listener of listeners) listener()
}

export function subscribeAnnouncements(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export const getAnnouncements = () => snapshot
