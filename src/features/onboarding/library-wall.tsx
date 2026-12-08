import { useEffect, useRef, useSyncExternalStore } from 'react'
import {
  getWall,
  setWall,
  subscribeWall,
  type Wall,
} from './library-wall-store'
import { createPortal } from 'react-dom'
import { CachedArtwork } from '@/features/library/cached-artwork'
import { libraryReady } from '@/features/motion/pack-3'

/** Lives at the root of the app, so it survives the route change from the welcome to the library. */
export function LibraryWallHost() {
  const current = useSyncExternalStore(subscribeWall, getWall)
  if (!current) return null
  return createPortal(<WallLayer wall={current} />, document.body)
}

function WallLayer({ wall: shown }: { wall: Wall }) {
  const layer = useRef<HTMLDivElement>(null)
  const grid = useRef<HTMLDivElement>(null)
  const title = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!layer.current || !grid.current) return
    void libraryReady(
      {
        wall: layer.current,
        tiles: [...grid.current.children] as HTMLElement[],
        title: title.current,
      },
      () => setWall(null),
    )
    // Once, for this wall.
  }, [])
  return (
    <div className="sh-wall" ref={layer} aria-hidden="true">
      <div className="sh-wall__title" ref={title}>
        {`Your library is ready · ${shown.games} ${shown.games === 1 ? 'game' : 'games'}`}
      </div>
      <div className="sh-wall__grid" ref={grid}>
        {shown.covers.map((id) => (
          <span key={id}>
            <CachedArtwork id={id} alt="" />
          </span>
        ))}
      </div>
    </div>
  )
}
