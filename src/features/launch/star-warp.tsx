import { useEffect, useMemo, useRef } from 'react'
import logo from '@/assets/brand/logo-icon.png'
import { after } from '@/features/motion/motion'
import { fromTo, go, useCancelled, wait } from './launch-kit'
import type { SplashProps } from './hex-fold'

/** A steady scatter between 0 and 1 (the streaks fall the same way every time). */
const spread = (index: number, salt: number) => {
  const x = Math.sin(index * 12.9898 + salt * 78.233) * 43758.5453
  return x - Math.floor(x)
}

const WORD = ['S', 'H', 'A', 'D', 'O', 'W', ' ', 'H', 'U', 'B']

/**
 * Star Warp (launch-splash design 2): a point of light opens into the 4-point star, its rays stretching across the
 * screen; streaks in your games' colours rush past like a jump to light speed; the rays pull back and the hex S
 * crystallises around the star; a soft flash, and Home blooms out of it. Performance mode has fewer streaks.
 */
export function StarWarp({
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
  const streaks = useMemo(
    () =>
      Array.from({ length: perf ? 24 : 90 }, (_, index) => {
        const cover = covers[index % covers.length]!
        return {
          angle: spread(index, 1) * 360,
          start: 40 + spread(index, 2) * 60,
          end: 700 + spread(index, 3) * 300,
          delay: 350 + spread(index, 4) * 900,
          colour: cover.colour,
        }
      }),
    [covers, perf],
  )
  const began = useRef(false)
  useEffect(() => {
    const element = root.current
    if (!element || began.current) return
    began.current = true
    const one = (selector: string) =>
      element.querySelector<HTMLElement>(selector)
    void (async () => {
      sound('starwarp-in')
      void fromTo(
        one('.sw-star'),
        { opacity: 0, scale: 0.05, rotate: 0 },
        { opacity: 1, scale: 1.2, rotate: 90 },
        { duration: 650, ease: 'outExpo' },
      )
      void fromTo(
        one('.sw-fh'),
        { opacity: 0, scaleX: 0 },
        { opacity: 1, scaleX: 1 },
        { duration: 500, delay: 200, ease: 'outExpo' },
      )
      void fromTo(
        one('.sw-fv'),
        { opacity: 0, scaleY: 0 },
        { opacity: 1, scaleY: 1 },
        { duration: 500, delay: 240, ease: 'outExpo' },
      )
      element
        .querySelectorAll<HTMLElement>('.sw-streak > i')
        .forEach((streak) => {
          const end = Number(streak.dataset.end)
          const start = Number(streak.dataset.start)
          after(Number(streak.dataset.delay), () => {
            if (cancelled.current) return
            void fromTo(
              streak,
              { opacity: 1, translateX: start, scaleX: 0.2 },
              { opacity: 0, translateX: end, scaleX: 2.5 },
              { duration: 520, ease: 'inQuad' },
            )
          })
        })
      void go(
        one('.sw-fh'),
        { opacity: 0, scaleX: 0 },
        { duration: 420, delay: 1350, ease: 'inExpo' },
      )
      void go(
        one('.sw-fv'),
        { opacity: 0, scaleY: 0 },
        { duration: 420, delay: 1350, ease: 'inExpo' },
      )
      void go(
        one('.sw-star'),
        { scale: 0.45, opacity: 0, rotate: 135 },
        { duration: 500, delay: 1350, ease: 'inOutCubic' },
      )
      void fromTo(
        one('.sw-logo'),
        { opacity: 0, scale: 1.5, filter: 'blur(14px)' },
        { opacity: 1, scale: 1, filter: 'blur(0px)' },
        { duration: 650, delay: 1450, ease: 'outCubic' },
      )
      element
        .querySelectorAll<HTMLElement>('.sw-word span')
        .forEach(
          (letter, index) =>
            void fromTo(
              letter,
              { opacity: 0, translateY: 12 },
              { opacity: 1, translateY: 0 },
              { duration: 360, delay: 1700 + index * 40, ease: 'outCubic' },
            ),
        )
      // starwarp-out just before the bloom, which waits for Home (within limits).
      const started = performance.now()
      await wait(2300)
      if (!preview)
        await Promise.race([
          ready,
          wait(Math.max(0, 2900 - (performance.now() - started))),
        ])
      if (cancelled.current) return
      sound('starwarp-out')
      flare?.()
      element.classList.add('is-flying')
      await wait(150)
      if (cancelled.current) return
      const bloom = one('.sw-bloom')
      void fromTo(
        bloom,
        { opacity: 0, scale: 1 },
        { opacity: 1, scale: 30 },
        { duration: 350, ease: 'outCubic' },
      ).then(() =>
        go(
          bloom,
          { opacity: 0, scale: 60 },
          { duration: 350, ease: 'outCubic' },
        ),
      )
      // The bloom is at its brightest 350 ms in: it fades out while the app fades in (400 ms, ease out).
      await wait(350)
      if (cancelled.current) return
      reveal?.()
      void go(one('.sw-center'), { opacity: 0 }, { duration: 200 })
      if (!preview)
        await go(
          one('.sw-layer'),
          { opacity: 0 },
          { duration: 400, ease: 'outCubic' },
        )
      else await wait(400)
      if (!cancelled.current) onDone()
    })()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one run per mount
  }, [])
  return (
    <div ref={root} className="sw-layer sh-launch__scene sw">
      <div className="sw-streaks">
        {streaks.map((streak, index) => (
          <span
            key={index}
            className="sw-streak"
            style={{ transform: `rotate(${streak.angle}deg)` }}
          >
            <i
              data-start={streak.start}
              data-end={streak.end}
              data-delay={streak.delay}
              style={{
                background: `linear-gradient(90deg, transparent, ${streak.colour}, #fff)`,
              }}
            />
          </span>
        ))}
      </div>
      <div className="sw-fh" />
      <div className="sw-fv" />
      <svg className="sw-star" viewBox="0 0 24 24" aria-hidden="true">
        <defs>
          <linearGradient id="sw-grad" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#c4b5fd" />
            <stop offset=".5" stopColor="#fff" />
            <stop offset="1" stopColor="#67e8f9" />
          </linearGradient>
        </defs>
        <path
          d="M12 0C12.7 8.6 15.4 11.3 24 12 15.4 12.7 12.7 15.4 12 24 11.3 15.4 8.6 12.7 0 12 8.6 11.3 11.3 8.6 12 0z"
          fill="url(#sw-grad)"
        />
      </svg>
      <div className="sw-center">
        <div className="sw-logo">
          <img src={logo} alt="" />
        </div>
        <div className="sw-word">
          {WORD.map((letter, index) => (
            <span key={index} className={index > 6 ? 'hub' : undefined}>
              {letter}
            </span>
          ))}
        </div>
      </div>
      <div className="sw-bloom" />
    </div>
  )
}
