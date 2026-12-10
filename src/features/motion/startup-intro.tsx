import { useEffect, useRef, useState } from 'react'
import logo from '@/assets/brand/logo-icon.png'
import { BrandWord } from '@/components/brand/brand-mark'
import { after, finishMotion } from './motion'
import { startupLogo } from './intro'
import { claimStartup, decideStartup } from './startup-store'

/**
 * D66 (part 4): a short SHADOW HUB logo every time the app starts, at most 700 ms. It never blocks: the
 * app loads and takes input behind it, the layer ignores the pointer, and the first key or press
 * skips the rest. Settings › Appearance › Start-up animation turns it off; reduced motion and
 * performance mode never show it.
 */
export function StartupIntro({ welcome = false }: { welcome?: boolean }) {
  const [shown, setShown] = useState(decideStartup)
  const layer = useRef<HTMLDivElement>(null)
  const icon = useRef<HTMLImageElement>(null)
  const glow = useRef<HTMLSpanElement>(null)
  const word = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (!shown || !layer.current || !icon.current || !claimStartup()) return
    const skip = () => finishMotion()
    window.addEventListener('keydown', skip, { once: true })
    window.addEventListener('pointerdown', skip, { once: true })
    // D89: the layer is opaque and covers the app, so it always goes: when the animation ends, when it fails
    // (a module that did not load), and at the latest after 1.5 s (a window whose frames are paused).
    void startupLogo({
      layer: layer.current,
      icon: icon.current,
      glow: glow.current,
      word: word.current,
    })
      .catch(() => {})
      .then(() => setShown(false))
    after(1500, () => setShown(false))
    return () => {
      window.removeEventListener('keydown', skip)
      window.removeEventListener('pointerdown', skip)
    }
  }, [shown])
  // The welcome has its own, longer logo: on a fresh install the route becomes /welcome a moment
  // after the first paint, and the short one gives way to it (it is not finished, only hidden).
  if (!shown || welcome) return null
  return (
    <div className="sh-startup" ref={layer} aria-hidden="true">
      <span className="sh-startup__mark">
        <span className="sh-startup__glow" ref={glow} />
        <img
          ref={icon}
          src={logo}
          alt=""
          className="sh-startup__icon"
          width={96}
          height={96}
        />
      </span>
      <span ref={word} className="sh-startup__word">
        <BrandWord />
      </span>
    </div>
  )
}
