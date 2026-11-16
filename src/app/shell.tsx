import { Outlet, useRouterState } from '@tanstack/react-router'
import { BannerArea } from '@/components/feedback/banner'
import { CommandPalette } from '@/components/shell/command-palette'
import { DetailPane } from '@/components/shell/detail-pane'
import { Sidebar } from '@/components/shell/sidebar'
import { TitleBar } from '@/components/shell/title-bar'
import '@/features/appearance/aurora-orbit.css'

/**
 * Desktop shell (Step 5.3, NDesktopLibrary.html + States.html): the app's own title bar, the
 * banner slot, then sidebar | content | detail pane on the library. Other pages (Settings, the
 * design preview) use the full width; Settings gets its own list in 5.7 (Batch E).
 */
export function Shell() {
  const path = useRouterState({ select: (state) => state.location.pathname })
  const library = path === '/library'
  // DISCOVER pages keep the sidebar (OB1).
  const discover = path.startsWith('/discover/')
  return (
    <div className="sh-shell">
      <TitleBar />
      <BannerArea />
      {library ? (
        <div className="sh-shell__body">
          <Sidebar />
          <main id="main-content" className="sh-shell__main">
            <Outlet />
          </main>
          <DetailPane />
        </div>
      ) : discover ? (
        <div className="sh-shell__body">
          <Sidebar />
          <main id="main-content" className="sh-shell__main">
            <Outlet />
          </main>
        </div>
      ) : (
        <main id="main-content" className="sh-shell__main">
          <Outlet />
        </main>
      )}
      <CommandPalette />
    </div>
  )
}
