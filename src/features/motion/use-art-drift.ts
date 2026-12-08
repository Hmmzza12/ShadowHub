import { useEffect, useRef, type RefObject } from 'react'
import { driftArt } from './pack-1'

/**
 * D66 (10): when the art behind a screen changes (another game is focused) the new picture drifts
 * in for 600 ms (1.08 → 1, 18 px) and then stays still. Not on first show, and nothing runs after.
 */
export function useArtDrift(
  art: RefObject<HTMLElement | null>,
  key: string | null | undefined,
) {
  const first = useRef(true)
  useEffect(() => {
    if (first.current) {
      first.current = false
      return
    }
    if (key && art.current) driftArt(art.current, null)
  }, [art, key])
}
