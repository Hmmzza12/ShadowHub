import { motionAllowed } from '@/features/motion/motion'
import { libraryIpc } from '@/lib/ipc'

export interface Wall {
  covers: string[]
  games: number
}

let wall: Wall | null = null
const listeners = new Set<() => void>()
export const subscribeWall = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
export const setWall = (next: Wall | null) => {
  wall = next
  listeners.forEach((listener) => listener())
}

/** Enough covers make a wall; fewer would look empty, so the welcome just opens the library. */
const MIN_COVERS = 8

/**
 * D66 (30): at the end of the welcome the covers that were found form a wall over the screen while the
 * library opens behind it, then the camera zooms into the wall and the real library is there. It is
 * asked for before the library opens; with motion off, or too few covers, it does nothing.
 */
export async function showLibraryWall(games: number) {
  if (!motionAllowed()) return
  try {
    const page = await libraryIpc.page(0, 30, 'all', '')
    const covers = (page.items ?? [])
      .map((item) => item.coverId)
      .filter((id): id is string => !!id)
    if (covers.length >= MIN_COVERS) setWall({ covers, games })
  } catch {
    // The wall is a flourish; the library opens without it.
  }
}

export const getWall = () => wall
