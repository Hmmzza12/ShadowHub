import { Link, Outlet } from '@tanstack/react-router'
import { requestCouchMode } from '@/features/couch/navigation'

export function Shell() {
  return (
    <div className="app-shell">
      <header className="app-bar">
        <Link className="wordmark" to="/library">
          SHADOW HUB
        </Link>
        <nav aria-label="Primary navigation">
          <button onClick={() => requestCouchMode(true)}>
            Couch mode · F11
          </button>
          <Link activeProps={{ 'aria-current': 'page' }} to="/library">
            Library
          </Link>
          <Link activeProps={{ 'aria-current': 'page' }} to="/settings">
            Settings
          </Link>
        </nav>
      </header>
      <main id="main-content">
        <Outlet />
      </main>
    </div>
  )
}
