import { useEffect, useState, type ReactNode } from 'react'
import './tv.css'

/**
 * D32: TV screens are laid out on a 1280 × 720 canvas scaled by min(width / 1280, height / 720),
 * so 16:9 fills the screen and 21:9 gets side gutters.
 */
export function TvCanvas({ children }: { children: ReactNode }) {
  const [scale, setScale] = useState(1)
  useEffect(() => {
    const fit = () =>
      setScale(
        Math.max(
          0.25,
          Math.min(window.innerWidth / 1280, window.innerHeight / 720),
        ),
      )
    fit()
    window.addEventListener('resize', fit)
    return () => window.removeEventListener('resize', fit)
  }, [])
  return (
    <div className="tv-stage">
      <div
        className="tv-canvas"
        style={{ transform: `translate(-50%, -50%) scale(${scale})` }}
      >
        {children}
      </div>
    </div>
  )
}
