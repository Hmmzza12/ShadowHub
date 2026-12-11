import { useEffect, useMemo, useRef } from 'react'
import logo from '@/assets/brand/logo-icon.png'
import type { LaunchSoundId } from '@/features/sound/engine'
import {
  all,
  fromTo,
  go,
  useCancelled,
  wait,
  type LaunchCover,
} from './launch-kit'
import { CoverArt } from './launch-parts'

export interface SplashProps {
  covers: LaunchCover[]
  /** Performance mode: no cover tiles (the flare stays). */
  perf: boolean
  /** Resolves when Home is ready: the flare waits for it, but never past about four seconds in all. */
  ready: Promise<void>
  sound: (id: LaunchSoundId) => void
  onDone: () => void
  /** A preview in a small frame: nothing to wait for, and no fade at the end. */
  preview?: boolean
  /** The flare begins (the app behind is ready by now). */
  flare?: () => void
  /** The bloom hands the screen over: the app fades in while this animation fades out. */
  reveal?: () => void
}

const OPACITY = [0, 0.62, 0.5, 0.4, 0.3, 0.24, 0.2, 0.16]
const WORD = ['S', 'H', 'A', 'D', 'O', 'W', ' ', 'H', 'U', 'B']

/** The hexagons around the logo, ring by ring (design 12's buildD). */
function hexes(covers: LaunchCover[]) {
  const out: { x: number; y: number; d: number; cover: LaunchCover }[] = []
  let n = 0
  // A step that shares no factor with the number of covers reaches every one of them before it repeats.
  const gcd = (x: number, y: number): number => (y === 0 ? x : gcd(y, x % y))
  const step = gcd(5, covers.length) === 1 ? 5 : 1
  for (let q = -7; q <= 7; q++)
    for (let r = -4; r <= 4; r++) {
      const d = Math.max(Math.abs(q), Math.abs(r), Math.abs(-q - r))
      if (d === 0) continue
      const x = 160 * (q + r / 2)
      const y = (172 * 0.75 + 8) * r
      if (Math.abs(x) > 760 || Math.abs(y) > 460) continue
      out.push({ x, y, d, cover: covers[(n++ * step) % covers.length]! })
    }
  return out
}

/**
 * Hex Fold → Star Bloom (launch-splash design 1): three bands fold into the hex S, the star glints, the outline
 * draws and SHADOW HUB spells out; your games fill the screen as hexagon tiles rippling out from the logo; then the
 * star flares its rays across the screen, the camera flies through the centre and Home blooms out of the flash. The
 * flare waits for Home to be ready (within limits), so the length follows the real loading.
 */
export function HexFold({
  covers,
  perf,
  ready,
  sound,
  onDone,
  preview,
  flare,
  reveal,
}: SplashProps) {
  const root = useRef<HTMLDivElement>(null)
  const cancelled = useCancelled()
  const tiles = useMemo(() => (perf ? [] : hexes(covers)), [covers, perf])
  const began = useRef(false)
  useEffect(() => {
    const element = root.current
    if (!element || began.current) return
    began.current = true
    const one = (selector: string) =>
      element.querySelector<HTMLElement>(selector)
    void (async () => {
      sound('hexfold-in')
      const slices = [one('.hf-s1'), one('.hf-s2'), one('.hf-s3')]
      const starts = [
        { translateX: -520, rotate: -10 },
        { translateX: 520, rotate: 8 },
        { translateX: -520, rotate: -6 },
      ]
      slices.forEach(
        (slice, index) =>
          void fromTo(
            slice,
            { ...starts[index]!, opacity: 0 },
            { translateX: 0, rotate: 0, opacity: 1 },
            { duration: 620, ease: 'outExpo', delay: index * 110 },
          ),
      )
      const logoBox = one('.hf-logo')
      void go(
        logoBox,
        { scale: 1.07 },
        { duration: 180, delay: 780, ease: 'outQuad' },
      ).then(() =>
        go(logoBox, { scale: 1 }, { duration: 180, ease: 'outQuad' }),
      )
      const glint = one('.hf-glint')
      void fromTo(
        glint,
        { opacity: 0, scale: 0.2, rotate: 0 },
        { opacity: 1, scale: 1.4, rotate: 22 },
        { duration: 350, delay: 820, ease: 'outCubic' },
      ).then(() =>
        go(glint, { opacity: 0, scale: 0.6, rotate: 45 }, { duration: 350 }),
      )
      void go(
        one('.hf-out'),
        { strokeDashoffset: 0 },
        { duration: 700, delay: 900, ease: 'inOutCubic' },
      )
      all(element, '.hf-word span').forEach(
        (letter, index) =>
          void fromTo(
            letter,
            { opacity: 0, translateY: 12 },
            { opacity: 1, translateY: 0 },
            { duration: 360, delay: 1000 + index * 40, ease: 'outCubic' },
          ),
      )
      void go(one('.hf-vig'), { opacity: 1 }, { duration: 600, delay: 1150 })
      for (let d = 1; d <= 7; d++) {
        all(element, `.hf-hex[data-d="${d}"]`).forEach(
          (tile, index) =>
            void fromTo(
              tile,
              { opacity: 0, scale: 0.6 },
              { opacity: OPACITY[d]!, scale: 1 },
              {
                duration: 520,
                delay: 1250 + (d - 1) * 110 + index * 18,
                ease: 'outBack(1.3)',
              },
            ),
        )
      }
      void go(
        one('.hf-hexes'),
        { rotate: 4, scale: 1.05 },
        { duration: 3000, delay: 1250, ease: 'linear' },
      )

      // Home is ready: the flare starts at 2.65 s, later if loading takes longer (never past about 3.2 s).
      const started = performance.now()
      await wait(2650)
      if (!preview)
        await Promise.race([
          ready,
          wait(Math.max(0, 3200 - (performance.now() - started))),
        ])
      if (cancelled.current) return
      sound('hexfold-out')
      flare?.()
      // Only transform and opacity move from here: the glows and text shadows that blur are dropped.
      element.classList.add('is-flying')
      void fromTo(
        glint,
        { opacity: 0, scale: 0.6, rotate: 45 },
        { opacity: 1, scale: 1.6, rotate: 90 },
        { duration: 420, ease: 'outExpo' },
      )
      void fromTo(
        one('.hf-fh'),
        { opacity: 0, scaleX: 0 },
        { opacity: 1, scaleX: 1 },
        { duration: 380, delay: 50, ease: 'outExpo' },
      )
      void fromTo(
        one('.hf-fv'),
        { opacity: 0, scaleY: 0 },
        { opacity: 1, scaleY: 1 },
        { duration: 380, delay: 80, ease: 'outExpo' },
      )
      void go(
        one('.hf-world'),
        { scale: 5, opacity: 0 },
        { duration: 700, delay: 250, ease: 'inExpo' },
      )
      void go(one('.hf-fh'), { opacity: 0 }, { duration: 300, delay: 650 })
      void go(one('.hf-fv'), { opacity: 0 }, { duration: 300, delay: 650 })
      const bloom = one('.hf-bloom')
      void fromTo(
        bloom,
        { opacity: 0, scale: 1 },
        { opacity: 1, scale: 30 },
        { duration: 350, delay: 600, ease: 'outCubic' },
      ).then(() =>
        go(
          bloom,
          { opacity: 0, scale: 60 },
          { duration: 350, ease: 'outCubic' },
        ),
      )
      // The bloom is at its brightest 950 ms in: it fades out while the app fades in (400 ms, ease out).
      await wait(950)
      if (cancelled.current) return
      reveal?.()
      if (!preview)
        await go(
          one('.hf-layer'),
          { opacity: 0 },
          { duration: 400, ease: 'outCubic' },
        )
      else await wait(400)
      if (!cancelled.current) onDone()
    })()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one run per mount
  }, [])
  return (
    <div ref={root} className="hf-layer sh-launch__scene hf">
      <div className="hf-world">
        <div className="hf-hexes">
          {tiles.map((tile, index) => (
            <span
              key={index}
              className="hf-hex"
              data-d={tile.d}
              style={{ left: tile.x, top: tile.y }}
            >
              <CoverArt cover={tile.cover} />
              <i>{tile.cover.title}</i>
            </span>
          ))}
        </div>
        <div className="hf-vig" />
        <div className="hf-center">
          <div className="hf-logo">
            {['hf-s1', 'hf-s2', 'hf-s3'].map((name) => (
              <span
                key={name}
                className={`hf-slice ${name}`}
                style={{ backgroundImage: `url(${logo})` }}
              />
            ))}
            <svg
              className="hf-outline"
              viewBox="0 0 250 250"
              aria-hidden="true"
            >
              <defs>
                <linearGradient id="hf-grad" x1="0" y1="0" x2="1" y2="1">
                  <stop offset="0" stopColor="#a78bfa" />
                  <stop offset="1" stopColor="#22d3ee" />
                </linearGradient>
              </defs>
              <polygon
                className="hf-out"
                points="125,8 226,66 226,184 125,242 24,184 24,66"
                fill="none"
                stroke="url(#hf-grad)"
                strokeWidth="2"
                strokeDasharray="700"
                strokeDashoffset="700"
              />
            </svg>
            <svg className="hf-glint" viewBox="0 0 24 24" aria-hidden="true">
              <path
                d="M12 0C12.6 9 15 11.4 24 12 15 12.6 12.6 15 12 24 11.4 15 9 12.6 0 12 9 11.4 11.4 9 12 0z"
                fill="#fff"
              />
            </svg>
          </div>
          <div className="hf-word">
            {WORD.map((letter, index) => (
              <span key={index} className={index > 6 ? 'hub' : undefined}>
                {letter}
              </span>
            ))}
          </div>
        </div>
      </div>
      <div className="hf-fh" />
      <div className="hf-fv" />
      <div className="hf-bloom" />
    </div>
  )
}
