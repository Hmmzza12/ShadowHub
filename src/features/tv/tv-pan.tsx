import { useEffect, useRef, type ReactNode } from 'react'

/** The rows that sit below the first screenful: focus in one of them scrolls the page up to it. */
const LOWER = '.tv-rows__favorites, .tv-shelf__favorites'

/**
 * D98: a Shadow Mode Home whose rows are taller than the screen. The page scrolls with the focus: moving down into
 * Favorites (or any row below) brings that row fully into view above the hint bar (the browser's own scroll-into-view,
 * with the padding the stylesheet gives it), the next row peeks, and moving back up to the hero or the first row
 * scrolls all the way back. The art and the hints stay where they are.
 *
 * While it is scrolled, `data-scrolled` lets the hero draw closer together, so the game's name stays below the top bar.
 */
export function TvPan({ children }: { children: ReactNode }) {
  const pan = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const element = pan.current
    if (!element) return
    const focused = (event: FocusEvent) => {
      const target = event.target
      if (
        target instanceof HTMLElement &&
        !target.closest(LOWER) &&
        typeof element.scrollTo === 'function'
      )
        element.scrollTo({ top: 0 })
    }
    const scrolled = () =>
      element.toggleAttribute('data-scrolled', element.scrollTop > 24)
    element.addEventListener('focusin', focused)
    element.addEventListener('scroll', scrolled, { passive: true })
    return () => {
      element.removeEventListener('focusin', focused)
      element.removeEventListener('scroll', scrolled)
    }
  }, [])
  return (
    <div className="tv-pan" ref={pan}>
      {children}
    </div>
  )
}
