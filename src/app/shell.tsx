import { useEffect, useLayoutEffect, useRef, useState } from 'react'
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
import {
  noteLocation,
  type GameOrigin,
} from '@/features/navigation/game-origin'
import { LibraryRoute } from '@/features/library/library-route'
import { ArtworkHost } from '@/features/artwork/artwork-host'
import { RateHost } from '@/features/rating/rate-host'
import {
  LibrarySearchContext,
  type KeptLibrarySearch,
} from '@/features/library/library-search'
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
  // Before the first paint: the new page is never drawn once at full opacity (a flash) before its fade starts.
  useLayoutEffect(() => {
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
 * D94: the library page, drawn by the shell and not by the router, so that it can stay mounted under a game's
 * page. Arriving from another page rises in as before; coming back from a game's page needs no motion, since
 * the library was never gone.
 */
function LibraryLayer() {
  const path = useRouterState({ select: (state) => state.location.pathname })
  const box = useRef<HTMLDivElement>(null)
  const previous = useRef(path)
  useEffect(() => {
    const from = previous.current
    previous.current = path
    if (from !== path && path === '/library' && !from.startsWith('/game/'))
      if (box.current) void riseIn(box.current)
  }, [path])
  return (
    <div ref={box} className="sh-route">
      <LibraryRoute />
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
  const search = useRouterState({
    select: (state) => state.location.search,
  }) as KeptLibrarySearch
  const library = path === '/library'
  // Back from a game's page returns to the view the game was opened from: the address it came from is kept.
  const lastLocation = useRef<GameOrigin | null>(null)
  useEffect(() => {
    const here = { pathname: path, search: search as Record<string, unknown> }
    noteLocation(lastLocation.current, here)
    lastLocation.current = here
  }, [path, search])
  // DISCOVER pages keep the sidebar (OB1).
  const discover = path.startsWith('/discover/')
  // D94: the library, with its scroll, its selection and its decoded covers, stays mounted under a game's page
  // (out of sight, out of reach) so that Back shows it at once instead of building it again behind the
  // motion. Any other page lets it go.
  const onGame = path.startsWith('/game/')
  const [kept, setKept] = useState(library)
  const keepLibrary = library || (onGame && kept)
  if (keepLibrary !== kept) setKept(keepLibrary)
  const [keptSearch, setKeptSearch] = useState<KeptLibrarySearch>({})
  if (
    library &&
    (keptSearch.filter !== search.filter || keptSearch.q !== search.q)
  )
    setKeptSearch({ filter: search.filter, q: search.q })
  const studio = useIsStudio()
  // D56: Studio's player bar sits under the library, the discover pages and a game's page.
  const player = studio && (library || discover || path.startsWith('/game/'))
  return (
    <div className="sh-shell" data-player={player || undefined}>
      <GlassBackdrop />
      <TitleBar />
      <BannerArea />
      {keepLibrary ? (
        <LibrarySearchContext.Provider value={onGame ? keptSearch : null}>
          <div
            className="sh-shell__body"
            data-away={onGame || undefined}
            inert={onGame || undefined}
          >
            <Sidebar />
            <main
              id={onGame ? undefined : 'main-content'}
              className="sh-shell__main"
            >
              <LibraryLayer />
            </main>
            <DetailPane />
          </div>
        </LibrarySearchContext.Provider>
      ) : discover ? (
        <div className="sh-shell__body">
          <Sidebar />
          <main id="main-content" className="sh-shell__main">
            <RouteTransition />
          </main>
        </div>
      ) : null}
      {library || discover ? null : (
        <main id="main-content" className="sh-shell__main">
          <RouteTransition />
        </main>
      )}
      {player ? <StudioPlayerBar /> : null}
      <CommandPalette />
      <RateHost />
      <ArtworkHost />
    </div>
  )
}
