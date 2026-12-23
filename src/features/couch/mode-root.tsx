import { useEffect, useRef, useState } from 'react'
import { playSound } from '@/features/sound/engine'
import { useSoundSync } from '@/features/sound/use-sound-sync'
import { markShadowModeSeen } from './shadow-mode-seen'
import { LibraryWallHost } from '@/features/onboarding/library-wall'
import { SessionSummary } from '@/features/shell/session-summary'
import { LaunchLayer } from '@/features/launch/launch-layer'
import { Outlet, useNavigate, useRouterState } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { couchIpc } from '@/lib/couch-ipc'
import { ONBOARDING_KEY, uiIpc } from '@/lib/ui-ipc'
import {
  ACTION_EVENT,
  ACTIVITY_EVENT,
  type Action,
} from '@/features/controller/input'
import {
  announceController,
  desktopBack,
} from '@/features/controller/desktop-controller'

import { MODE_EVENT, requestCouchMode, type ModeRequest } from './navigation'
import { useOpenOnConnect } from './open-on-connect'
import './couch.css'
import { ToastViewport } from '@/components/feedback/toast-viewport'
import { UnlockWatcher } from '@/features/achievements/unlock-watcher'
import { useMinimizeOnLaunch } from '@/features/settings/minimize-on-launch'
export function ModeRoot() {
  const navigate = useNavigate()
  const couch = useRouterState({
    select: (s) => s.location.pathname.startsWith('/tv'),
  })
  const state = useQuery({
    queryKey: ['couch-settings'],
    queryFn: couchIpc.state,
    staleTime: Infinity,
  })
  // D39: the window minimizes when a game starts, if Settings says so for this mode.
  useMinimizeOnLaunch(couch)
  // D67: the sound engine and the motion guard learn about Shadow Mode and a running game.
  useSoundSync(couch)
  // D69: once Shadow Mode has been used, its tooltip stops explaining what it is.
  useEffect(() => {
    if (couch) markShadowModeSeen()
  }, [couch])
  // D67: Shadow Mode's own sound as it opens (and with the start-up logo when the app starts in it).
  const wasCouch = useRef(couch)
  useEffect(() => {
    if (couch && !wasCouch.current) playSound('shadowEnter')
    wasCouch.current = couch
  }, [couch])
  const initialized = useRef(false)
  const changing = useRef(false)
  const [error, setError] = useState('')
  // A new PC opens the welcome first (5.9); a failed read never blocks the app.
  const onboarding = useQuery({
    queryKey: ONBOARDING_KEY,
    queryFn: uiIpc.onboarding,
    staleTime: Infinity,
    retry: false,
  })
  const ready = !onboarding.isPending
  const onWelcome = useRouterState({
    select: (s) => s.location.pathname === '/welcome',
  })
  useEffect(() => {
    if (!state.data || !ready || initialized.current) return
    initialized.current = true
    if (onboarding.data === 'pending') {
      if (!onWelcome) void navigate({ to: '/welcome' })
    } else if (state.data.fullscreen) void navigate({ to: '/tv' })
  }, [state.data, ready, onboarding.data, onWelcome, navigate])
  useOpenOnConnect(
    !couch &&
      !onWelcome &&
      ready &&
      onboarding.data !== 'pending' &&
      state.data?.preferences.openOnConnect === true,
    () => requestCouchMode(true),
  )
  useEffect(() => {
    const change = async (enabled: boolean, page?: ModeRequest['page']) => {
      if (changing.current) return
      changing.current = true
      try {
        await couchIpc.fullscreen(enabled)
        setError('')
        await navigate({ to: enabled ? (page ?? '/tv') : '/library' })
      } catch (cause) {
        setError(
          typeof cause === 'string'
            ? cause
            : 'Window mode could not be changed. Use F11 to retry or Alt+F4 to close.',
        )
      } finally {
        changing.current = false
      }
    }
    const mode = (event: Event) => {
      const { fullscreen, page } = (event as CustomEvent<ModeRequest>).detail
      void change(fullscreen, page)
    }
    const keyboard = (event: KeyboardEvent) => {
      if (event.key === 'F11') {
        event.preventDefault()
        if (!event.repeat) void change(!couch)
      }
    }
    // On the desktop the pad only switches to TV mode (≡) and goes back like Esc (B).
    const controller = (event: Event) => {
      if (couch) return
      const action = (event as CustomEvent<Action>).detail
      if (action === 'menu') void change(true)
      else if (action === 'back') desktopBack()
    }
    const activity = () => {
      if (!couch) announceController()
    }
    window.addEventListener(MODE_EVENT, mode)
    window.addEventListener('keydown', keyboard)
    window.addEventListener(ACTION_EVENT, controller)
    window.addEventListener(ACTIVITY_EVENT, activity)
    return () => {
      window.removeEventListener(ACTIVITY_EVENT, activity)
      window.removeEventListener(MODE_EVENT, mode)
      window.removeEventListener('keydown', keyboard)
      window.removeEventListener(ACTION_EVENT, controller)
    }
  }, [navigate, couch])
  return (
    <>
      {error && (
        <aside role="alert" className="couch-mode-error">
          {error} <button onClick={() => setError('')}>Dismiss</button>
        </aside>
      )}
      <Outlet />
      {couch ? null : <ToastViewport />}
      <LaunchLayer />
      <SessionSummary tv={couch} />
      <UnlockWatcher />
      <LibraryWallHost />
    </>
  )
}
