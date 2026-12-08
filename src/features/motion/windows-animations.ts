import { useSyncExternalStore } from 'react'

const QUERY = '(prefers-reduced-motion: reduce)'

function subscribe(listener: () => void) {
  if (typeof window === 'undefined' || !window.matchMedia) return () => {}
  const list = window.matchMedia(QUERY)
  list.addEventListener('change', listener)
  return () => list.removeEventListener('change', listener)
}

/**
 * What Windows is doing right now: true when its "Show animations" is off (the web view reports it as a
 * request for reduced motion). Read live, so it follows a change made in Windows while Settings is open.
 */
export function useWindowsAnimationsOff() {
  return useSyncExternalStore(
    subscribe,
    () => typeof window !== 'undefined' && !!window.matchMedia?.(QUERY).matches,
    () => false,
  )
}

/** "Follow Windows · animations are off in Windows": says what following Windows means right now. */
export function followWindowsText(animationsOff: boolean) {
  return `Follow Windows · animations are ${animationsOff ? 'off' : 'on'} in Windows`
}

/** The one-line hint under Reduce motion: "Off" is the way to play animations when Windows has them off. */
export const OFF_HINT = '“Off” plays animations even when Windows has them off.'
