import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  couchIpc,
  defaultCouchSettings,
  type CouchSettings,
} from '@/lib/couch-ipc'
import { emitAction, emitActivity, type Pad } from './input'
import { ControllerRuntime } from './runtime'
import { ControllerContext } from './controller-context'
import { startInputTracking } from './last-input'

export function ControllerProvider({ children }: { children: ReactNode }) {
  const client = useQueryClient()
  const preferences = useQuery({
    queryKey: ['couch-settings'],
    queryFn: couchIpc.state,
    staleTime: Infinity,
  })
  const settings = preferences.data?.preferences ?? defaultCouchSettings
  const [devices, setDevices] = useState<{
    pads: Pad[]
    active: number | null
  }>({ pads: [], active: null })
  const runtime = useRef<ControllerRuntime | null>(null)
  // The mouse cursor hides while the keyboard or a controller is in use, and the hints follow the last of them.
  useEffect(() => startInputTracking(), [])
  useEffect(() => {
    if (typeof navigator.getGamepads !== 'function') return
    const instance = new ControllerRuntime(
      {
        read: () => navigator.getGamepads(),
        frame: (callback) => window.requestAnimationFrame(callback),
        cancelFrame: (handle) => window.cancelAnimationFrame(handle),
        delay: (fn, ms) => window.setTimeout(fn, ms),
        cancelDelay: (handle) => window.clearTimeout(handle),
        now: () => performance.now(),
      },
      defaultCouchSettings,
      emitAction,
      (pads, active) => setDevices({ pads, active }),
      emitActivity,
    )
    runtime.current = instance
    const resume = () => {
      if (!document.hidden && document.hasFocus()) instance.start()
      else instance.stop()
    }
    const wake = () => {
      resume()
      instance.wake()
    }
    window.addEventListener('focus', resume)
    window.addEventListener('blur', resume)
    document.addEventListener('visibilitychange', resume)
    window.addEventListener('gamepadconnected', wake)
    window.addEventListener('gamepaddisconnected', wake)
    resume()
    return () => {
      instance.stop()
      runtime.current = null
      window.removeEventListener('focus', resume)
      window.removeEventListener('blur', resume)
      document.removeEventListener('visibilitychange', resume)
      window.removeEventListener('gamepadconnected', wake)
      window.removeEventListener('gamepaddisconnected', wake)
    }
  }, [])
  useEffect(() => {
    runtime.current?.configure(settings)
  }, [settings])
  const save = async (next: CouchSettings) => {
    const saved = await couchIpc.save(next)
    client.setQueryData(
      ['couch-settings'],
      (old: { fullscreen: boolean } | undefined) => ({
        ...old,
        preferences: saved,
      }),
    )
  }
  return (
    <ControllerContext.Provider
      value={{
        settings,
        ...devices,
        select: (index) => runtime.current?.select(index),
        save,
        available: typeof navigator.getGamepads === 'function',
      }}
    >
      {children}
    </ControllerContext.Provider>
  )
}
