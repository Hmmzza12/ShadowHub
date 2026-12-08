import { useEffect, useRef } from 'react'
import { Outlet, useRouterState } from '@tanstack/react-router'
import { BannerArea } from '@/components/feedback/banner'
import { CommandPalette } from '@/components/shell/command-palette'
import { DetailPane } from '@/components/shell/detail-pane'
import { Sidebar } from '@/components/shell/sidebar'
import { StudioPlayerBar } from '@/components/shell/studio-player'
import { TitleBar } from '@/components/shell/title-bar'
import { GlassBackdrop } from '@/features/appearance/glass/glass-backdrop'
import { useIsStudio } from '@/features/appearance/appearance-context'
import { riseIn } from '@/features/motion/moments'
import '@/features/appearance/aurora-orbit.css'
import '@/features/appearance/studio.css'
import '@/features/appearance/aurora-silver.css'
import '@/features/appearance/obsidian-rows.css'

/**
 * D54: a page that replaces another (Library to Details and back) fades in over 180 ms and rises
 * 8 px. Only a change of page does it; the first draw and a changed filter or search do not.
 */
function RouteTransition() {
  const path = useRouterState({ select: (state) => state.location.pathname })
  const box = useRef<HTMLDivElement>(null)
  const previous = useRef(path)
  useEffect(() => {
    if (previous.current !== path && box.current) void riseIn(box.current)
    previous.current = path
  }, [path])
  return (
    <div ref={box} className="sh-route">
      <Outlet />
    </div>
  )
}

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
  const studio = useIsStudio()
  // D56: Studio's player bar sits under the library, the discover pages and a game's page.
  const player = studio && (library || discover || path.startsWith('/game/'))
  return (
    <div className="sh-shell" data-player={player || undefined}>
      <GlassBackdrop />
      <TitleBar />
      <BannerArea />
      {library ? (
        <div className="sh-shell__body">
          <Sidebar />
          <main id="main-content" className="sh-shell__main">
            <RouteTransition />
          </main>
          <DetailPane />
        </div>
      ) : discover ? (
        <div className="sh-shell__body">
          <Sidebar />
          <main id="main-content" className="sh-shell__main">
            <RouteTransition />
          </main>
        </div>
      ) : (
        <main id="main-content" className="sh-shell__main">
          <RouteTransition />
        </main>
      )}
      {player ? <StudioPlayerBar /> : null}
      <CommandPalette />
    </div>
  )
}
