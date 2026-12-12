import { createContext } from 'react'

/**
 * Where a screen's hints are drawn: the one hint bar of the Shadow Mode shell, fixed to the bottom of the window outside
 * every scrolling page. A screen only says what its hints are; they are drawn in that bar (so they never scroll with the
 * page). Hints inside a sheet or a window (which are not in a screen) stay in their own place.
 */
export const HintSlotContext = createContext<HTMLElement | null>(null)
