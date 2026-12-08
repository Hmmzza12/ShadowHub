import { useEffect, useState, type MouseEvent } from 'react'
import { shadowModeSeen } from '@/features/couch/shadow-mode-seen'
import { useNavigate } from '@tanstack/react-router'
import { BrandMark } from '@/components/brand/brand-mark'
import { requestCouchMode } from '@/features/couch/navigation'
import { useRunningGame } from '@/features/shell/shell-data'
import { windowIpc } from '@/lib/window-ipc'
import './shell.css'

function minutesSince(startedAt: number | null, now: number) {
  return startedAt ? Math.max(0, Math.floor((now - startedAt) / 60_000)) : null
}

/**
 * The app's own 40 px title bar (D35). Dragging empty space starts the native move loop, so the
 * window snaps to screen edges; double-click maximizes or restores. Snap Layouts open with Win+Z.
 */
export function TitleBar() {
  const navigate = useNavigate()
  const running = useRunningGame()
  const [maximized, setMaximized] = useState(false)
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    windowIpc
      .isMaximized()
      .then(setMaximized)
      .catch(() => {})
  }, [])
  useEffect(() => {
    if (!running) return
    const timer = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(timer)
  }, [running])

  const fromEmptySpace = (event: MouseEvent) =>
    !(event.target as HTMLElement).closest('button, a')
  const toggleMaximize = () =>
    windowIpc
      .toggleMaximize()
      .then(setMaximized)
      .catch(() => {})
  const minutes = running ? minutesSince(running.startedAt, now) : null

  return (
    <header
      className="sh-titlebar"
      onMouseDown={(event) => {
        if (event.button === 0 && event.detail === 1 && fromEmptySpace(event))
          void windowIpc.startDrag().catch(() => {})
      }}
      onDoubleClick={(event) => {
        if (fromEmptySpace(event)) toggleMaximize()
      }}
    >
      <div className="sh-titlebar__brand">
        <BrandMark />
        {__BETA__ ? <span className="sh-titlebar__beta">BETA</span> : null}
      </div>
      <div>
        {running ? (
          <span className="sh-running">
            <span className="sh-dot" aria-hidden="true" />
            Playing {running.title ?? 'a game'}
            {minutes === null ? '' : ` · ${minutes} min`}
          </span>
        ) : null}
      </div>
      <div className="sh-titlebar__end">
        {__DESIGN_PREVIEW__ ? (
          <button
            type="button"
            className="sh-titlebar__tool"
            aria-label="Design preview"
            title="Design preview (test builds only)"
            onClick={() => void navigate({ to: '/dev/feedback' })}
          >
            <span aria-hidden="true">◇</span>
          </button>
        ) : null}
        <button
          type="button"
          className="sh-titlebar__tool"
          aria-label="Shadow Mode (F11)"
          title={
            shadowModeSeen()
              ? 'Shadow Mode (F11)'
              : 'Shadow Mode (F11): the big-screen mode for your TV and controller'
          }
          onClick={() => requestCouchMode(true)}
        >
          <svg
            aria-hidden="true"
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
          >
            <rect x="3" y="5" width="18" height="12" rx="2" />
            <path d="M8 21h8" />
          </svg>
        </button>
        <button
          type="button"
          className="sh-titlebar__tool"
          aria-label="Settings"
          title="Settings"
          onClick={() => void navigate({ to: '/settings' })}
        >
          <svg
            aria-hidden="true"
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
          >
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
          </svg>
        </button>
        <span className="sh-titlebar__divider" aria-hidden="true" />
        <button
          type="button"
          className="sh-window-control"
          aria-label="Minimize"
          onClick={() => void windowIpc.minimize().catch(() => {})}
        >
          <span aria-hidden="true">–</span>
        </button>
        <button
          type="button"
          className="sh-window-control"
          aria-label={maximized ? 'Restore' : 'Maximize'}
          onClick={toggleMaximize}
        >
          <span aria-hidden="true">{maximized ? '❐' : '▢'}</span>
        </button>
        <button
          type="button"
          className="sh-window-control sh-window-control--close"
          aria-label="Close"
          onClick={() => void windowIpc.close().catch(() => {})}
        >
          <span aria-hidden="true">✕</span>
        </button>
      </div>
    </header>
  )
}
