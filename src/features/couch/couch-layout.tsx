import { useEffect, useRef } from 'react'
import { BrandMark } from '@/components/brand/brand-mark'
import {
  Link,
  Outlet,
  useNavigate,
  useRouterState,
} from '@tanstack/react-router'
import { useController } from '@/features/controller/controller-context'
import {
  ACTION_EVENT,
  buttonHint,
  isDirection,
  type Action,
} from '@/features/controller/input'
import {
  focusables,
  focusScope,
  moveFocus,
} from '@/features/controller/spatial'
import { requestCouchMode } from './navigation'
import './couch.css'

export function CouchLayout() {
  const { pads, active, settings, available } = useController()
  const pad = pads.find((p) => p.index === active)
  const binding = JSON.parse(settings.bindingsJson) as number[]
  const path = useRouterState({ select: (s) => s.location.pathname })
  const navigate = useNavigate()
  const lastFocus = useRef<HTMLElement | null>(null)
  useEffect(() => {
    const scope = focusScope()
    const target = scope?.querySelector<HTMLElement>('[data-focus-default]')
    target?.focus()
  }, [path])
  useEffect(() => {
    const act = (action: Action) => {
      const scope = focusScope()
      if (!scope) return
      if (isDirection(action)) {
        const consumed = new CustomEvent('couch-grid-direction', {
          detail: action,
          cancelable: true,
        })
        document.activeElement?.dispatchEvent(consumed)
        if (!consumed.defaultPrevented) moveFocus(action)
      } else if (action === 'confirm') {
        const focused = document.activeElement
        if (focused instanceof HTMLElement && scope.contains(focused))
          focused.click()
        else focusables(scope)[0]?.focus()
      } else if (action === 'back') {
        // Back goes back one step and never leaves TV mode; on the TV home it does nothing.
        // TV mode is left with F11 or "Desktop" (the power menu's "Exit TV mode" in 5.6).
        const close = scope.querySelector<HTMLElement>('[data-couch-back]')
        if (scope.tagName === 'DIALOG') close?.click()
        else if (path !== '/couch' && path !== '/couch/')
          void navigate({ to: '/couch' })
      } else if (scope.tagName !== 'DIALOG') {
        if (action === 'pageUp' || action === 'pageDown') {
          scope.querySelector('.couch-grid')?.dispatchEvent(
            new CustomEvent('couch-grid-page', {
              detail: action === 'pageUp' ? -1 : 1,
            }),
          )
        } else if (action === 'menu' || action === 'options')
          void navigate({ to: '/couch/settings' })
        else
          scope.querySelector<HTMLElement>(`[data-action="${action}"]`)?.click()
      }
    }
    const controller = (e: Event) => act((e as CustomEvent<Action>).detail)
    const keydown = (e: KeyboardEvent) => {
      if (e.altKey || e.ctrlKey || e.metaKey) return
      const editing =
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement
      const directions: Record<string, Action> = {
        ArrowUp: 'up',
        ArrowDown: 'down',
        ArrowLeft: 'left',
        ArrowRight: 'right',
        Escape: 'back',
      }
      const action = directions[e.key]
      if (!editing && e.repeat && (e.key === 'Enter' || e.key === ' ')) {
        e.preventDefault()
        return
      }
      if (action && (!editing || action === 'back')) {
        e.preventDefault()
        e.stopPropagation()
        if (isDirection(action) || !e.repeat) act(action)
      }
      if (e.key === 'Tab') {
        const scope = focusScope()
        if (scope?.tagName === 'DIALOG') {
          const items = focusables(scope)
          const index = items.indexOf(document.activeElement as HTMLElement)
          if (
            items.length &&
            ((e.shiftKey && index <= 0) ||
              (!e.shiftKey && index === items.length - 1))
          ) {
            e.preventDefault()
            items[e.shiftKey ? items.length - 1 : 0]?.focus()
          }
        }
      }
    }
    const remember = () => {
      lastFocus.current =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null
    }
    const restore = () => {
      if (lastFocus.current?.isConnected)
        lastFocus.current.focus({ preventScroll: true })
    }
    window.addEventListener(ACTION_EVENT, controller)
    window.addEventListener('keydown', keydown, true)
    window.addEventListener('blur', remember)
    window.addEventListener('focus', restore)
    return () => {
      window.removeEventListener(ACTION_EVENT, controller)
      window.removeEventListener('keydown', keydown, true)
      window.removeEventListener('blur', remember)
      window.removeEventListener('focus', restore)
    }
  }, [navigate, path])
  return (
    <div className="couch-shell" data-couch-scope>
      <header className="couch-header">
        <Link to="/couch" className="wordmark">
          <BrandMark size="large" />
        </Link>
        <nav aria-label="Couch navigation">
          <Link to="/couch">Library</Link>
          <Link to="/couch/settings">Settings</Link>
          <button onClick={() => requestCouchMode(false)}>Desktop · F11</button>
        </nav>
      </header>
      <main className="couch-content">
        <Outlet />
      </main>
      <footer className="couch-hints">
        <span>
          {pad
            ? `${pad.id.slice(0, 70)}${pad.mapping === 'standard' ? '' : ' · Unmapped: configure in Settings'}`
            : available
              ? // Chromium only reveals a pad after its first button press.
                'Press any button on your controller'
              : 'Gamepad API unavailable · Keyboard available'}
        </span>
        {pad ? (
          <span>
            {buttonHint(pad, binding[0]!)} / Enter · Select |{' '}
            {buttonHint(pad, binding[1]!)} / Esc · Back | D-pad / arrows ·
            Navigate | {buttonHint(pad, binding[2]!)} · Settings
            {path.includes('/game/')
              ? ` | ${buttonHint(pad, binding[3]!)} · Favorite`
              : ` | ${buttonHint(pad, binding[9]!)} · Search`}
          </span>
        ) : (
          <span>Enter · Select | Esc · Back | Arrows · Navigate</span>
        )}
      </footer>
    </div>
  )
}
