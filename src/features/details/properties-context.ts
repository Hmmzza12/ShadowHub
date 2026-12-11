import { createContext, useContext } from 'react'

/** Whether Game properties is drawn full screen for the D-pad (Shadow Mode). */
export const WindowContext = createContext({ tv: false })
export const useTvWindow = () => useContext(WindowContext).tv
