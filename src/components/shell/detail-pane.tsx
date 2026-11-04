import { useEffect, useState, useSyncExternalStore } from 'react'
import { useAppearance } from '@/features/appearance/appearance-context'
import { GameSummary } from '@/features/library/game-summary'
import { useLibrarySelection } from '@/features/library/selection'
import { appearanceIpc } from '@/lib/appearance-ipc'
import './shell.css'

const DRAWER_QUERY = '(max-width: 1279px)'

function useDrawerMode() {
  return useSyncExternalStore(
    (listener) => {
      if (typeof window.matchMedia !== 'function') return () => {}
      const query = window.matchMedia(DRAWER_QUERY)
      query.addEventListener('change', listener)
      return () => query.removeEventListener('change', listener)
    },
    () =>
      typeof window.matchMedia === 'function' &&
      window.matchMedia(DRAWER_QUERY).matches,
    () => false,
  )
}

const ChevronRight = () => (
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
    <path d="M9 6l6 6-6 6" />
  </svg>
)
const ChevronLeft = () => (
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
    <path d="M15 6l-6 6 6 6" />
  </svg>
)

/**
 * The right-hand detail pane (Batch C "nothing selected"). Wide windows show it in place and
 * remember whether it is open, per PC; from 1000 to 1279 px it is a drawer opened on demand (D33).
 * "Select a game" shows only until the first selection; then the pane keeps its last game. The
 * rest of the game's details move in with phase 5.5.
 */
export function DetailPane() {
  const { appearance, replace } = useAppearance()
  const drawer = useDrawerMode()
  const { game } = useLibrarySelection()
  const [drawerOpen, setDrawerOpen] = useState(false)
  const open = drawer ? drawerOpen : appearance.detailPaneOpen

  const setOpen = (next: boolean) => {
    if (drawer) {
      setDrawerOpen(next)
      return
    }
    replace({ ...appearance, detailPaneOpen: next })
    appearanceIpc
      .setDetailPaneOpen(next)
      .then(replace)
      .catch(() => replace({ ...appearance, detailPaneOpen: !next }))
  }

  useEffect(() => {
    if (!drawer || !drawerOpen) return
    const close = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setDrawerOpen(false)
    }
    window.addEventListener('keydown', close)
    return () => window.removeEventListener('keydown', close)
  }, [drawer, drawerOpen])

  return (
    <>
      {open ? null : (
        <button
          type="button"
          className="sh-pane-toggle sh-pane-open"
          aria-label="Show details"
          title="Show details"
          aria-controls="sh-detail-pane"
          aria-expanded={false}
          onClick={() => setOpen(true)}
        >
          <ChevronLeft />
        </button>
      )}
      <aside
        id="sh-detail-pane"
        className="sh-pane"
        aria-label="Details"
        hidden={!open}
      >
        <button
          type="button"
          className="sh-pane-toggle sh-pane__close"
          aria-label="Hide details"
          title="Hide details"
          aria-controls="sh-detail-pane"
          aria-expanded={true}
          onClick={() => setOpen(false)}
        >
          <ChevronRight />
        </button>
        {game ? (
          <GameSummary key={game.id} game={game} />
        ) : (
          <div className="sh-pane__empty">
            <h2>Select a game</h2>
            <p>Its saves, playtime and actions show here.</p>
            <p style={{ marginTop: 6 }}>
              <kbd className="sh-kbd">↑</kbd>
              <kbd className="sh-kbd">↓</kbd>
              <kbd className="sh-kbd">←</kbd>
              <kbd className="sh-kbd">→</kbd> move ·{' '}
              <kbd className="sh-kbd">Enter</kbd>
              open · <kbd className="sh-kbd">Ctrl K</kbd> search
            </p>
          </div>
        )}
      </aside>
    </>
  )
}
