import { useEffect, useRef, useState } from 'react'
import logo from '@/assets/brand/logo-icon.png'
import { StoreMark } from '@/components/library/store-mark'
import { ACTION_EVENT, type Action } from '@/features/controller/input'
import { ACTIVITY_EVENT } from '@/features/controller/input'
import type { LaunchSoundId } from '@/features/sound/engine'
import { takeInput } from './launch-store'
import { motionAllowed, preloadMotion } from '@/features/motion/motion'
import { all, fromTo, go, useCancelled, type LaunchCover } from './launch-kit'
import { CoverArt, Stage } from './launch-parts'

const STORES: [string, string][] = [
  ['steam', 'Steam'],
  ['epic', 'Epic Games Store'],
  ['gog', 'GOG'],
  ['ubisoft', 'Ubisoft Connect'],
  ['ea', 'EA app'],
]
const WORD = ['S', 'H', 'A', 'D', 'O', 'W', ' ', 'H', 'U', 'B']

/** A line of the intro, word by word; the words in `hl` take the gradient. */
function Line({ words, hl }: { words: string[]; hl?: string }) {
  return (
    <div className="in-line">
      {words.map((word, index) => (
        <span key={index} className={word === hl ? 'w hl' : 'w'}>
          {word}
        </span>
      ))}
    </div>
  )
}

/** The logo, SHADOW HUB, the line under it and the way on: the last screen of the intro, and what a skip shows. */
function Final({ animated, onGo }: { animated: boolean; onGo: () => void }) {
  const button = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    button.current?.focus()
  }, [])
  return (
    <div className={animated ? 'in-final in-final--in' : 'in-final'}>
      <div className="in-glow in-glow--on" />
      <img className="in-logo in-logo--on" src={logo} alt="" />
      <div className="in-word in-word--on" aria-label="SHADOW HUB">
        {WORD.map((letter, index) => (
          <span key={index}>{letter}</span>
        ))}
      </div>
      <div className="in-tag">Your whole library. One home.</div>
      <button ref={button} type="button" className="in-go" onClick={onGo}>
        Let’s find your games ›
      </button>
    </div>
  )
}

/**
 * The first-launch intro (intro-prototype, D104): press any key, then your covers ("All your games."), the
 * stores ("Every store. One place."), the save shield ("Your saves, protected."), the Shadow Mode ring ("Built for
 * the couch.") and the logo with "Your whole library. One home." and the way into the welcome. Skip at any time
 * (Skip ›, Esc, B) for the last screen. With animations off it is only that last screen; performance mode plays a
 * short version.
 */
export function Intro({
  covers,
  still,
  short,
  sound,
  stopSound,
  onStart,
  onDone,
}: {
  covers: LaunchCover[]
  /** Windows animations are off (or Reduce motion): the last screen only. */
  still: boolean
  /** Performance mode: about four seconds. */
  short: boolean
  sound: (id: LaunchSoundId) => void
  stopSound: () => void
  /** The intro began (it is then never played again by itself). */
  onStart: () => void
  onDone: () => void
}) {
  const [phase, setPhase] = useState<'press' | 'play' | 'final'>(
    still ? 'final' : 'press',
  )
  const root = useRef<HTMLDivElement>(null)
  const cancelled = useCancelled()
  const phaseRef = useRef(phase)
  useEffect(() => {
    phaseRef.current = phase
  })
  useEffect(() => {
    if (still) onStart()
    // Anime.js is loaded before the press, so the scenes never wait for it.
    else void preloadMotion().catch(() => undefined)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once
  }, [])

  const start = () => {
    if (phaseRef.current !== 'press') return
    onStart()
    // The soundtrack plays only when the scenes will play. Where motion is off after all (the setting changed under
    // it), the intro is its last screen and a short sting, never twelve seconds of music over a still logo.
    if (!motionAllowed(false, true)) {
      sound('hexfold-out')
      setPhase('final')
      return
    }
    sound('intro-full')
    setPhase('play')
  }
  const skip = () => {
    if (phaseRef.current !== 'play') return
    stopSound()
    sound('hexfold-out')
    setPhase('final')
  }
  const leave = () => {
    const element = root.current
    void go(element, { opacity: 0 }, { duration: 500 }).then(() => {
      if (!cancelled.current) onDone()
    })
  }

  // Any key, click or controller button begins it; Esc and B skip it; Enter and A take the last screen's way on. The
  // screen behind never sees them (the store hands them over here).
  useEffect(() => {
    takeInput((event) => {
      const now = phaseRef.current
      if (event.type === 'keydown') {
        const key = event as KeyboardEvent
        if (now === 'press') {
          key.preventDefault()
          start()
        } else if (key.key === 'Escape' && now === 'play') {
          key.preventDefault()
          skip()
        } else if (
          (key.key === 'Enter' || key.key === ' ') &&
          now === 'final'
        ) {
          key.preventDefault()
          leave()
        }
      } else if (event.type === 'pointerdown') {
        if (now === 'press') start()
      } else if (event.type === ACTIVITY_EVENT) {
        if (now === 'press') start()
      } else if (event.type === ACTION_EVENT) {
        const kind = (event as CustomEvent<Action>).detail
        if (now === 'play' && kind === 'back') skip()
        else if (now === 'final' && kind === 'confirm') leave()
      }
    })
    return () => takeInput(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the handler reads the refs
  }, [])

  // The timeline (intro-prototype's play()), written as delays from the press.
  const played = useRef(false)
  useEffect(() => {
    if (phase !== 'play' || played.current) return
    played.current = true
    const element = root.current
    if (!element) return
    const q = (selector: string) => element.querySelector<HTMLElement>(selector)
    const words = (scene: string) => all(element, `${scene} .w`)
    const show = (list: HTMLElement[], delay: number, step = 140) =>
      list.forEach(
        (word, index) =>
          void fromTo(
            word,
            { opacity: 0, translateY: 20, filter: 'blur(8px)' },
            { opacity: 1, translateY: 0, filter: 'blur(0px)' },
            { duration: 420, delay: delay + index * step },
          ),
      )
    const scene = (selector: string, from: number, until: number) => {
      void fromTo(
        q(selector),
        { opacity: 0 },
        { opacity: 1 },
        { duration: 400, delay: from },
      )
      void go(q(selector), { opacity: 0 }, { duration: 400, delay: until })
    }
    void fromTo(
      q('.in-glow'),
      { opacity: 0, scale: 0.7 },
      { opacity: 1, scale: 1 },
      { duration: 1600, ease: 'outCubic' },
    )
    // If nothing is drawn a moment in (a build where the animation did not run), do not play the rest over a blank
    // screen: the last screen, and the short sting in place of the soundtrack.
    window.setTimeout(() => {
      const glow = q('.in-glow')
      if (cancelled.current || phaseRef.current !== 'play' || !glow) return
      if (Number(getComputedStyle(glow).opacity) < 0.05) {
        stopSound()
        sound('hexfold-out')
        setPhase('final')
      }
    }, 900)
    void fromTo(
      q('.in-skip'),
      { opacity: 0 },
      { opacity: 1 },
      { duration: 600, delay: 800 },
    )
    // 1 · All your games.
    scene('.in-s1', 300, short ? 1500 : 2500)
    void fromTo(
      q('.in-grid'),
      { translateY: 120, translateX: 60 },
      { translateY: -40, translateX: -60 },
      { duration: short ? 1800 : 2600, delay: 300, ease: 'linear' },
    )
    show(words('.in-s1'), 700)
    let logoAt = 9400
    if (short) logoAt = 1800
    else {
      // 2 · Every store. One place.
      scene('.in-s2', 2700, 4700)
      all(element, '.in-tile').forEach(
        (tile, index) =>
          void fromTo(
            tile,
            { opacity: 0, translateY: 60, rotate: -12, scale: 0.6 },
            { opacity: 1, translateY: 0, rotate: 0, scale: 1 },
            { duration: 520, delay: 2750 + index * 90, ease: 'outBack(1.6)' },
          ),
      )
      show(words('.in-s2'), 3200)
      // 3 · Your saves, protected.
      scene('.in-s3', 4900, 6900)
      void fromTo(
        q('.in-level'),
        { translateY: 28 },
        { translateY: 0 },
        { duration: 900, delay: 5100, ease: 'outCubic' },
      )
      void fromTo(
        q('.in-check'),
        { strokeDashoffset: 14 },
        { strokeDashoffset: 0 },
        { duration: 320, delay: 5900 },
      )
      show(words('.in-s3'), 5300)
      // 4 · Built for the couch.
      scene('.in-s4', 7100, 9100)
      void fromTo(
        q('.in-tv'),
        { scale: 1.08, rotateX: 8 },
        { scale: 1, rotateX: 0 },
        { duration: 900, delay: 7100, ease: 'outCubic' },
      )
      const ring = q('.in-ring')
      all(element, '.in-rc').forEach((_, index) => {
        const left = 40 + index * 108 - 5
        const style = { left: `${left}px` }
        if (index === 0) Object.assign(ring?.style ?? {}, style)
        else
          window.setTimeout(
            () => {
              if (cancelled.current || !ring) return
              ring.style.left = style.left
              ring.dataset.hop = String(index)
            },
            7700 + (index - 1) * 300,
          )
      })
      show(words('.in-s4'), 7500)
    }
    // The logo.
    void fromTo(
      q('.in-logo--play'),
      {
        opacity: 0,
        scale: 0.4,
        rotate: -30,
        filter: 'blur(12px) brightness(2)',
      },
      { opacity: 1, scale: 1, rotate: 0, filter: 'blur(0px) brightness(1)' },
      { duration: 900, delay: logoAt, ease: 'outBack(1.4)' },
    )
    all(element, '.in-word--play span').forEach(
      (letter, index) =>
        void fromTo(
          letter,
          { opacity: 0, translateY: 18, filter: 'blur(6px)' },
          { opacity: 1, translateY: 0, filter: 'blur(0px)' },
          { duration: 380, delay: logoAt + 500 + index * 45 },
        ),
    )
    void fromTo(
      q('.in-tag--play'),
      { opacity: 0, translateY: 10 },
      { opacity: 1, translateY: 0 },
      { duration: 500, delay: logoAt + 1200 },
    )
    void fromTo(
      q('.in-go--play'),
      { opacity: 0, scale: 0.9 },
      { opacity: 1, scale: 1 },
      { duration: 420, delay: logoAt + 1600, ease: 'outBack' },
    )
    void go(
      q('.in-skip'),
      { opacity: 0 },
      { duration: 300, delay: logoAt + 1600 },
    )
    window.setTimeout(() => {
      if (!cancelled.current && phaseRef.current === 'play') setPhase('final')
    }, logoAt + 2400)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one run per play
  }, [phase])

  return (
    <div ref={root} className="in-root" data-phase={phase}>
      <Stage>
        <div className="in-cv">
          {phase === 'final' ? (
            <Final animated={!still} onGo={leave} />
          ) : (
            <>
              <div className="in-glow" />
              <div className="in-scene in-s1">
                <div className="in-grid">
                  {Array.from({ length: 27 }, (_, index) => (
                    <span key={index} className="in-c">
                      <CoverArt cover={covers[index % covers.length]!} />
                    </span>
                  ))}
                </div>
                <Line words={['All', 'your', 'games.']} hl="games." />
              </div>
              <div className="in-scene in-s2">
                <div className="in-tiles">
                  {STORES.map(([id, name]) => (
                    <span key={id} className="in-tile">
                      <StoreMark source={id} label={name} />
                    </span>
                  ))}
                </div>
                <Line words={['Every', 'store.', 'One', 'place.']} hl="One" />
              </div>
              <div className="in-scene in-s3">
                <svg
                  className="in-shield"
                  width="180"
                  height="210"
                  viewBox="0 0 24 28"
                  aria-hidden="true"
                >
                  <defs>
                    <clipPath id="in-sh">
                      <path d="M12 1.5l9.5 3.8v7c0 6-4.1 10.6-9.5 12.6C6.6 22.9 2.5 18.3 2.5 12.3v-7z" />
                    </clipPath>
                    <linearGradient id="in-gm" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0" stopColor="#5eead4" />
                      <stop offset="1" stopColor="#22d3ee" />
                    </linearGradient>
                  </defs>
                  <path
                    d="M12 1.5l9.5 3.8v7c0 6-4.1 10.6-9.5 12.6C6.6 22.9 2.5 18.3 2.5 12.3v-7z"
                    fill="none"
                    stroke="#5eead4"
                    strokeWidth=".8"
                  />
                  <rect
                    className="in-level"
                    x="0"
                    y="0"
                    width="24"
                    height="28"
                    fill="url(#in-gm)"
                    clipPath="url(#in-sh)"
                    opacity=".9"
                    style={{ transform: 'translateY(28px)' }}
                  />
                  <path
                    className="in-check"
                    d="M8 13.5l3 3 5.5-6"
                    fill="none"
                    stroke="#04040a"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeDasharray="14"
                    strokeDashoffset="14"
                  />
                </svg>
                <Line
                  words={['Your', 'saves,', 'protected.']}
                  hl="protected."
                />
              </div>
              <div className="in-scene in-s4">
                <div className="in-tv">
                  <b className="in-tvt">{covers[0]?.title ?? 'Star Drift'}</b>
                  <div className="in-rw">
                    {Array.from(
                      { length: 6 },
                      (_, index) => covers[(index + 1) % covers.length]!,
                    ).map((cover, index) => (
                      <span key={index} className="in-rc">
                        <CoverArt cover={cover} />
                      </span>
                    ))}
                  </div>
                  <span
                    className="in-ring"
                    style={{ left: 35, top: 239, width: 102, height: 146 }}
                  />
                </div>
                <Line words={['Built', 'for', 'the', 'couch.']} hl="couch." />
              </div>
              <img className="in-logo in-logo--play" src={logo} alt="" />
              <div className="in-word in-word--play">
                {WORD.map((letter, index) => (
                  <span key={index}>{letter}</span>
                ))}
              </div>
              <div className="in-tag in-tag--play">
                Your whole library. One home.
              </div>
              <button
                type="button"
                className="in-go in-go--play"
                onClick={leave}
                tabIndex={-1}
              >
                Let’s find your games ›
              </button>
              {phase === 'play' ? (
                <button type="button" className="in-skip" onClick={skip}>
                  Skip ›
                </button>
              ) : (
                <button type="button" className="in-press" onClick={start}>
                  <img src={logo} alt="" />
                  <span>PRESS ANY KEY</span>
                </button>
              )}
            </>
          )}
        </div>
      </Stage>
    </div>
  )
}
