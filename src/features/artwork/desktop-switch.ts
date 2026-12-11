import { requestCouchMode } from '@/features/couch/navigation'

/** Leaves Shadow Mode for the desktop (what "Switch" does when something needs the desktop). */
export const couchIpcFree = () => requestCouchMode(false)
