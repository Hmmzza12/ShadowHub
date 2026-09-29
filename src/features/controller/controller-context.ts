import { createContext, useContext } from 'react'
import { defaultCouchSettings, type CouchSettings } from '@/lib/couch-ipc'
import type { Pad } from './input'

export const ControllerContext = createContext<{
  settings: CouchSettings
  pads: Pad[]
  active: number | null
  select: (index: number) => void
  save: (settings: CouchSettings) => Promise<void>
  available: boolean
}>({
  settings: defaultCouchSettings,
  pads: [] as Pad[],
  active: null as number | null,
  select: () => {},
  save: async () => {},
  available: false,
})
export const useController = () => useContext(ControllerContext)
