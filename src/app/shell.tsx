import { Link, Outlet } from '@tanstack/react-router'
import { requestCouchMode } from '@/features/couch/navigation'
import { BannerArea } from '@/components/feedback/banner'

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
          {__DESIGN_PREVIEW__ ? (
            <Link activeProps={{ 'aria-current': 'page' }} to="/dev/feedback">
              Design preview
            </Link>
          ) : null}
        </nav>
      </header>
      <BannerArea />
      <main id="main-content">
        <Outlet />
      </main>
    </div>
  )
}
