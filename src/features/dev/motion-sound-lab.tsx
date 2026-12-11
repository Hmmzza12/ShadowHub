import { useRef, useState } from 'react'
import { Button } from '@/components/feedback/button'
import { toasts } from '@/features/feedback/toast-queue'
import { popFavoriteOver, popStar } from '@/features/motion/moments'
import {
  getMotionConditions,
  setMotionConditions,
} from '@/features/motion/motion'
import {
  countUp,
  driftArt,
  flyHeart,
  playLaunch,
  reflowTiles,
  revealFound,
  slideTab,
  snapshotTiles,
  tiltCover,
  untiltCover,
} from '@/features/motion/pack-1'
import {
  countDiscount,
  drawEmptyIcon,
  fanCovers,
  fillHoldRing,
  popHints,
  releaseHoldRing,
  staggerResults,
} from '@/features/motion/pack-2'
import {
  clearFade,
  fadeToBlack,
  padBack,
  padGone,
  shakeField,
  shakeIcon,
  slideSettingsPage,
} from '@/features/motion/pack-3'
import { splashThen } from '@/features/motion/play-splash'
import { launchPlayer } from '@/features/launch/launch-store'
import { SettingsSection } from '@/features/settings/settings-controls'
import { useUiPreferences } from '@/features/settings/ui-preferences'
import {
  playLaunchSound,
  playSound,
  silenceNow,
  type LaunchSoundId,
} from '@/features/sound/engine'
import { SOUND_IDS, SOUNDS, SPRITE } from '@/features/sound/sounds'
import './motion-sound-lab.css'

/**
 * D91: the beta's Motion & sound lab (Settings › About, beta builds only). Every sound of the sound pack
 * and every animation moment that can be shown on its own has a Play button; "Play all" runs them one
 * after another. Animations here run at full motion even when Reduce motion (or performance mode) is on,
 * and go back to the person's setting when they end; sounds are the real ones at the person's volume,
 * and are silent while a game runs, like everywhere else. A moment that needs a real screen says where
 * to see it.
 */

const wait = (ms: number) =>
  new Promise<void>((resolve) => window.setTimeout(resolve, ms))

/** Full motion while a demo runs: Reduce motion and performance mode are lifted, then given back. */
let fullMotion = 0
let saved: ReturnType<typeof getMotionConditions> | null = null
async function atFullMotion<T>(work: () => Promise<T>): Promise<T> {
  if (fullMotion === 0) {
    saved = getMotionConditions()
    setMotionConditions({
      reduceMotion: false,
      performanceMode: false,
      ignoreSystem: true,
    })
  }
  fullMotion += 1
  try {
    return await work()
  } finally {
    fullMotion -= 1
    if (fullMotion === 0 && saved) {
      setMotionConditions({
        reduceMotion: saved.reduceMotion,
        performanceMode: saved.performanceMode,
        ignoreSystem: saved.ignoreSystem,
      })
      saved = null
    }
  }
}

/** The demo's own little set, in the stage: one at a time, built from plain markup. */
function make(stage: HTMLElement, html: string) {
  const box = document.createElement('div')
  box.className = 'sh-lab__demo'
  box.innerHTML = html
  stage.replaceChildren(box)
  return box
}
const q = <T extends Element>(root: ParentNode, selector: string) =>
  root.querySelector(selector) as T
const qa = <T extends Element>(root: ParentNode, selector: string) =>
  Array.from(root.querySelectorAll(selector)) as T[]
const covers = (count: number) =>
  Array.from(
    { length: count },
    (_, i) =>
      `<span class="sh-lab-cover" data-flip="c${i}" style="--hue:${(i * 47 + 200) % 360}">${String.fromCharCode(65 + i)}</span>`,
  ).join('')

interface Demo {
  number: string
  name: string
  /** What it does, in a few words. */
  about: string
  /** Shown on the stage; absent when the moment needs a real screen. */
  play?: (stage: HTMLElement) => Promise<unknown> | void
  /** Where to see it for real, when there is no stage demo. */
  live?: string
}

const DEMOS: Demo[] = [
  {
    number: '1',
    name: 'Theme switch reveal',
    about: 'The new theme spreads in a circle from the card you clicked.',
    live: 'Settings › Appearance: pick another theme.',
  },
  {
    number: '2',
    name: 'Focus glides on Shadow Mode',
    about: 'One ring slides from tile to tile.',
    live: 'Shadow Mode: move between games.',
  },
  {
    number: '3',
    name: 'Grid reflow',
    about: 'Tiles glide to their new places when a filter changes.',
    play: async (stage) => {
      const box = make(stage, `<div class="sh-lab__grid">${covers(6)}</div>`)
      const grid = q<HTMLElement>(box, '.sh-lab__grid')
      await wait(300)
      const before = snapshotTiles(grid)
      grid.append(...Array.from(grid.children).reverse())
      reflowTiles(grid, before)
      await wait(900)
    },
  },
  {
    number: '4',
    name: 'Play launch',
    about: 'The button fills like a short loading bar, then "Running".',
    play: async (stage) => {
      const box = make(
        stage,
        `<div class="sh-lab__row"><span class="sh-lab-cover" data-art>P</span><div class="sh-lab-button"><span class="sh-lab-button__fill"></span><b>Play</b></div></div>`,
      )
      const button = q<HTMLElement>(box, '.sh-lab-button')
      const label = q<HTMLElement>(button, 'b')
      await playLaunch({
        button,
        fill: q<HTMLElement>(box, '.sh-lab-button__fill'),
        cover: q<HTMLElement>(box, '[data-art]'),
        running: () => {
          label.textContent = 'Running · 0 min'
        },
      })
      await wait(700)
    },
  },
  {
    number: '5',
    name: 'Wishlist heart flies',
    about: 'The heart pops and a copy flies to the Wishlist count.',
    play: async (stage) => {
      const box = make(
        stage,
        `<div class="sh-lab__row"><span class="sh-lab-heart">♥</span><span class="sh-lab-count">Wishlist <b>3</b></span></div>`,
      )
      const count = q<HTMLElement>(box, '.sh-lab-count b')
      await flyHeart(q<HTMLElement>(box, '.sh-lab-heart'), count, () => {
        count.textContent = '4'
      })
      await wait(400)
    },
  },
  {
    number: '6',
    name: 'Scan reveal',
    about: 'Each found game drops into the grid and the counter ticks.',
    play: async (stage) => {
      const box = make(
        stage,
        `<div class="sh-lab__grid">${covers(6)}</div><p class="sh-lab__note">Found <b>0</b> games</p>`,
      )
      const counter = q<HTMLElement>(box, 'b')
      revealFound(qa<HTMLElement>(box, '.sh-lab-cover'), (shown) => {
        counter.textContent = String(shown)
      })
      await wait(1600)
    },
  },
  {
    number: '7',
    name: 'Numbers count up',
    about: 'The numbers count up from zero and settle.',
    play: async (stage) => {
      const box = make(
        stage,
        `<div class="sh-lab__row"><span class="sh-lab-number"><b>0</b> games</span><span class="sh-lab-number"><b>0</b> h played</span></div>`,
      )
      const numbers = qa<HTMLElement>(box, 'b')
      await Promise.all(
        [128, 1480].map((to, index) =>
          countUp(
            to,
            (value) => {
              numbers[index]!.textContent = String(value)
            },
            { index },
          ),
        ),
      )
    },
  },
  {
    number: '9',
    name: 'Page slide (Shadow Mode tabs)',
    about: 'The new page slides in from the side you moved towards.',
    play: async (stage) => {
      const box = make(stage, `<div class="sh-lab-page">A new page</div>`)
      slideTab(null, q<HTMLElement>(box, '.sh-lab-page'), 1)
      await wait(700)
    },
  },
  {
    number: '10',
    name: 'Art drift',
    about: 'The art fades in with a short drift, then stops.',
    play: async (stage) => {
      const box = make(
        stage,
        `<div class="sh-lab-art"><span class="sh-lab-art__title">Hollow Tide</span></div>`,
      )
      driftArt(
        q<HTMLElement>(box, '.sh-lab-art'),
        q<HTMLElement>(box, '.sh-lab-art__title'),
      )
      await wait(900)
    },
  },
  {
    number: '12',
    name: 'Hover tilt',
    about: 'A cover tilts towards the pointer and eases back flat.',
    play: async (stage) => {
      const box = make(
        stage,
        `<div class="sh-lab__row"><span class="sh-lab-cover sh-lab-cover--big">T</span></div>`,
      )
      const cover = q<HTMLElement>(box, '.sh-lab-cover')
      const at = cover.getBoundingClientRect()
      tiltCover(cover, { x: at.right - 6, y: at.top + 6 })
      await wait(700)
      untiltCover(cover)
      await wait(400)
    },
  },
  {
    number: '15',
    name: 'Hold ≡ ring',
    about: 'A ring fills while you hold, and runs back when you let go early.',
    play: async (stage) => {
      const box = make(
        stage,
        `<svg class="sh-lab-ring" viewBox="0 0 80 80" aria-hidden="true"><circle cx="40" cy="40" r="36" fill="none" stroke="currentColor" stroke-width="5" stroke-linecap="round" transform="rotate(-90 40 40)"/></svg>`,
      )
      const ring = q<SVGElement>(box, 'circle')
      fillHoldRing(ring, 1200)
      await wait(600)
      await releaseHoldRing(ring)
    },
  },
  {
    number: '16',
    name: 'Switches and segmented controls',
    about: 'The knob lands with a small bounce and the track fades its colour.',
    play: async (stage) => {
      const box = make(
        stage,
        `<div class="sh-lab__row"><span class="sh-toggle__track" style="position:relative"></span><span class="sh-toggle__track sh-toggle__track--on" style="position:relative"></span></div>`,
      )
      const [off, on] = qa<HTMLElement>(box, '.sh-toggle__track')
      await wait(250)
      off!.classList.add('sh-toggle__track--on')
      on!.classList.remove('sh-toggle__track--on')
      await wait(500)
    },
  },
  {
    number: '17',
    name: 'Search results appear',
    about: 'Results slide in one after another.',
    play: async (stage) => {
      const box = make(
        stage,
        `<ul class="sh-lab__list">${[
          'Hollow Tide',
          'Hollow Knight',
          'Hollow Hearts',
          'Hollow Moon',
          'Hollow Ridge',
        ]
          .map((title) => `<li>${title}</li>`)
          .join('')}</ul>`,
      )
      staggerResults(qa<HTMLElement>(box, 'li'))
      await wait(900)
    },
  },
  {
    number: '18',
    name: 'Sale badge counts',
    about: 'The discount counts up to its real value.',
    play: async (stage) => {
      const box = make(stage, `<span class="sh-lab-badge">−0%</span>`)
      await countDiscount(q<HTMLElement>(box, '.sh-lab-badge'), 75)
      await wait(300)
    },
  },
  {
    number: '19',
    name: 'Empty state draws itself',
    about: 'The icon draws line by line, then the text fades up.',
    play: async (stage) => {
      const box = make(
        stage,
        `<div class="sh-lab__empty"><svg viewBox="0 0 64 64" width="64" height="64" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="10" y="14" width="44" height="36" rx="6"/><path d="M10 26h44M24 38h16"/></svg><p>Nothing here yet</p></div>`,
      )
      drawEmptyIcon(
        qa<SVGGeometryElement>(box, 'rect, path'),
        qa<HTMLElement>(box, 'p'),
      )
      await wait(1300)
    },
  },
  {
    number: '20',
    name: 'Toast with a timer line',
    about: 'A thin line shows how long Undo stays; hovering pauses it.',
    play: () => {
      toasts.done({
        title: 'Removed from wishlist',
        detail: 'Hollow Tide',
        action: { label: 'Undo', run: () => {} },
      })
    },
  },
  {
    number: '21',
    name: 'Controller connected',
    about: 'The hint bar pops in one button at a time.',
    play: async (stage) => {
      const box = make(
        stage,
        `<div class="sh-lab__hints">${[
          'Ⓐ Play',
          'Ⓧ Details',
          'Ⓨ Favorite',
          '☰ Menu',
        ]
          .map((hint) => `<span class="sh-lab-hint">${hint}</span>`)
          .join('')}</div>`,
      )
      popHints(qa<HTMLElement>(box, '.sh-lab-hint'))
      await wait(1000)
    },
  },
  {
    number: '22',
    name: 'Hide or remove a game',
    about: 'The tile folds away and its neighbours close the gap.',
    play: async (stage) => {
      const box = make(stage, `<div class="sh-lab__grid">${covers(6)}</div>`)
      const grid = q<HTMLElement>(box, '.sh-lab__grid')
      await wait(300)
      const before = snapshotTiles(grid)
      grid.children[2]?.remove()
      reflowTiles(grid, before)
      await wait(800)
    },
  },
  {
    number: '23',
    name: 'New collection',
    about: 'The chosen covers fly together and fan into a stack.',
    play: async (stage) => {
      const box = make(
        stage,
        `<div class="sh-lab__row">${covers(3)}<span class="sh-lab-stack">Stack</span></div>`,
      )
      await fanCovers(
        qa<HTMLElement>(box, '.sh-lab-cover'),
        q<HTMLElement>(box, '.sh-lab-stack'),
      )
      await wait(500)
    },
  },
  {
    number: '25',
    name: 'Game launch splash',
    about: 'The art fills the screen, "Starting…", and the app dims away.',
    play: () => splashThen('Hollow Tide', async () => {}),
  },
  {
    number: '28',
    name: '"No results" nudge',
    about: 'The magnifier shakes once; a wrong field shakes too.',
    play: async (stage) => {
      const box = make(
        stage,
        `<div class="sh-lab__row"><span class="sh-lab-icon">⌕</span><span class="sh-lab-field">Wrong value</span></div>`,
      )
      await Promise.all([
        shakeIcon(q<HTMLElement>(box, '.sh-lab-icon')),
        shakeField(q<HTMLElement>(box, '.sh-lab-field')),
      ])
    },
  },
  {
    number: '32',
    name: 'Settings page slide',
    about: 'The new page slides in from the direction of the item you picked.',
    play: async (stage) => {
      const box = make(stage, `<div class="sh-lab-page">Another page</div>`)
      slideSettingsPage(q<HTMLElement>(box, '.sh-lab-page'), 1)
      await wait(700)
    },
  },
  {
    number: '35',
    name: 'Sleep / restart fade',
    about: 'The screen dims to black with a small line, then comes back.',
    play: async () => {
      await fadeToBlack('Going to sleep…')
      await wait(900)
      clearFade()
    },
  },
  {
    number: '36',
    name: 'Controller disconnected',
    about: 'The hint bar folds away and a small card drops in.',
    play: async (stage) => {
      const box = make(
        stage,
        `<div class="sh-lab__hints">${['Ⓐ Play', 'Ⓧ Details', 'Ⓨ Favorite']
          .map((hint) => `<span class="sh-lab-hint">${hint}</span>`)
          .join(
            '',
          )}</div><div class="sh-lab-card">Controller disconnected · Press any button to reconnect</div>`,
      )
      const hints = qa<HTMLElement>(box, '.sh-lab-hint')
      const card = q<HTMLElement>(box, '.sh-lab-card')
      padGone(hints, card)
      await wait(1200)
      await padBack(hints, card)
    },
  },
  {
    number: '★',
    name: 'Favorite star',
    about: 'A star pops with six dots when a game becomes a favorite.',
    play: async (stage) => {
      const box = make(
        stage,
        `<div class="sh-lab__row"><span class="sh-lab-starbox"><span class="sh-lab-star">★</span></span><span class="sh-lab-cover sh-lab-cover--big">F</span></div>`,
      )
      await Promise.all([
        popStar(q<HTMLElement>(box, '.sh-lab-star')),
        popFavoriteOver(q<HTMLElement>(box, '.sh-lab-cover')),
      ])
    },
  },
  {
    number: '8',
    name: 'Backup done',
    about: 'The shield fills, a check draws and the copy count ticks.',
    live: 'Back up a game in Saves, or Back up now.',
  },
  {
    number: '11',
    name: 'Year in review swipe',
    about: 'Cards swipe like stories.',
    live: 'Stats › Year in review.',
  },
  {
    number: '13',
    name: 'Quick menu cascade',
    about: 'The sheet slides in and its rows follow one by one.',
    live: 'Shadow Mode: press ≡.',
  },
  {
    number: '14',
    name: 'Cover → game page',
    about: 'The cover flies into the game page and back.',
    live: 'Library: open a game, then Back.',
  },
  {
    number: '24',
    name: 'Scan this PC',
    about: 'The refresh icon turns only while the scan runs.',
    live: 'Library › Scan.',
  },
  {
    number: '26',
    name: 'Session summary',
    about: 'A card with what happened when you come back from a game.',
    live: 'Close a game you started from SHADOW HUB.',
  },
  {
    number: '27',
    name: 'Drag into a collection',
    about: 'A cover follows the pointer and shrinks into the collection.',
    live: 'Library: drag a cover onto a collection in the sidebar.',
  },
  {
    number: '29',
    name: 'Year in review finale',
    about: 'One burst of confetti on the last card.',
    live: 'Stats › Year in review, the last card.',
  },
  {
    number: '30',
    name: 'Library ready',
    about: 'The found covers form a wall and the camera zooms into it.',
    live: 'Settings › About › Welcome, to the end.',
  },
  {
    number: '31',
    name: 'Glass parallax',
    about: 'The blurred art behind the panels moves against the mouse.',
    live: 'The Glass theme: move the mouse.',
  },
  {
    number: '33',
    name: 'Shadow Mode opens',
    about: 'The art fades up, the tabs drop in and the row cascades.',
    live: 'Switch to Shadow Mode.',
  },
  {
    number: '34',
    name: 'Shadow Mode collection opens',
    about: 'The stack fans out and its covers fly into the grid.',
    live: 'Shadow Mode › Collections: open one.',
  },
  {
    number: 'S',
    name: 'Start-up logo',
    about: 'The logo, once, as the app starts (700 ms at most).',
    live: 'Restart the app (Settings › Appearance › Start-up animation).',
  },
  {
    number: 'D57',
    name: 'Opening a game on Shadow Mode',
    about: 'The card grows into the game page.',
    live: 'Shadow Mode: press A on a game.',
  },
]

const LAUNCH_DEMOS = [
  [
    'intro',
    'First-launch intro',
    'Press any key, your covers, the stores, the save shield, the couch, the logo (about 12 s).',
  ],
  [
    'hexfold',
    'Hex Fold → Star Bloom',
    'The default launch animation: your games as hexagons, then the star flares and Home blooms.',
  ],
  [
    'warp',
    'Star Warp',
    'The other launch animation: a jump to light speed in your games’ colours.',
  ],
] as const
const LAUNCH_TRACKS: readonly (readonly [LaunchSoundId, string, string])[] = [
  [
    'hexfold-in',
    'Hex Fold · in',
    'Plays as the launch animation starts, and ends on a soft held pad.',
  ],
  [
    'hexfold-out',
    'Hex Fold · out',
    'Plays when the star flare starts (Home is ready), and when the intro is skipped.',
  ],
  ['starwarp-in', 'Star Warp · in', 'Plays as Star Warp starts.'],
  ['starwarp-out', 'Star Warp · out', 'Plays just before the bloom.'],
  [
    'intro-full',
    'First-launch intro',
    'The whole intro, timed to its scenes (about 12 s).',
  ],
]

export function MotionSoundLab() {
  const stage = useRef<HTMLDivElement>(null)
  const ui = useUiPreferences().preferences
  const [busy, setBusy] = useState<string | null>(null)
  const stopped = useRef(false)

  const playOne = async (demo: Demo) => {
    if (!demo.play || !stage.current) return
    await atFullMotion(async () => {
      await demo.play!(stage.current!)
    })
  }

  const playAnimations = async () => {
    if (!stage.current) return
    stopped.current = false
    setBusy('animations')
    try {
      for (const demo of DEMOS) {
        if (stopped.current) break
        if (!demo.play) continue
        await playOne(demo)
        await wait(450)
      }
    } finally {
      stage.current?.replaceChildren()
      setBusy(null)
    }
  }

  const playSounds = async () => {
    stopped.current = false
    setBusy('sounds')
    try {
      for (const id of SOUND_IDS) {
        if (stopped.current) break
        playSound(id, { sample: true, position: 3, score: 7 })
        await wait(Math.max(350, SPRITE[SOUNDS[id].sprite][1] + 200))
      }
    } finally {
      setBusy(null)
    }
  }

  const stop = () => {
    stopped.current = true
    silenceNow()
  }

  const soundOff = !ui.soundEnabled || ui.soundVolume <= 0
  return (
    <SettingsSection title="Motion & sound lab" plain>
      <div className="sh-lab">
        <p className="sh-lab__lead">
          Beta only. Play any animation or sound on its own. Animations here run
          at full motion even when Reduce motion is on; everywhere else the
          setting still applies. Sounds play at your Sound volume, and not while
          a game runs.
          {soundOff
            ? ' Sound is off in Settings › Sound, so nothing will be heard.'
            : ''}
        </p>
        <div className="sh-lab__bar">
          <Button
            variant="secondary"
            disabled={busy !== null}
            onClick={() => void playAnimations()}
          >
            Play all animations
          </Button>
          <Button
            variant="secondary"
            disabled={busy !== null}
            onClick={() => void playSounds()}
          >
            Play all sounds
          </Button>
          {busy ? (
            <Button variant="secondary" onClick={stop}>
              Stop
            </Button>
          ) : null}
        </div>
        <div className="sh-lab__stage" ref={stage} aria-live="off" />

        <h3 className="sh-lab__h">Animations</h3>
        <ul className="sh-lab__items">
          {DEMOS.map((demo) => (
            <li key={`${demo.number}-${demo.name}`} className="sh-lab__item">
              <span className="sh-lab__no">{demo.number}</span>
              <span className="sh-lab__text">
                <b>{demo.name}</b>
                <span>{demo.about}</span>
                {demo.live ? (
                  <span className="sh-lab__live">See it: {demo.live}</span>
                ) : null}
              </span>
              {demo.play ? (
                <Button
                  variant="secondary"
                  disabled={busy !== null}
                  aria-label={`Play ${demo.name}`}
                  onClick={() => void playOne(demo)}
                >
                  Play
                </Button>
              ) : null}
            </li>
          ))}
        </ul>

        <h3 className="sh-lab__h">Launch and intro</h3>
        <ul className="sh-lab__items">
          {LAUNCH_DEMOS.map(([kind, name, about]) => (
            <li key={kind} className="sh-lab__item">
              <span className="sh-lab__no">Lau</span>
              <span className="sh-lab__text">
                <b>{name}</b>
                <span>{about}</span>
              </span>
              <Button
                variant="secondary"
                aria-label={`Play ${name}`}
                onClick={() => launchPlayer.play(kind, { full: true })}
              >
                Play
              </Button>
            </li>
          ))}
          {LAUNCH_TRACKS.map(([id, name, about]) => (
            <li key={id} className="sh-lab__item">
              <span className="sh-lab__no">Lau</span>
              <span className="sh-lab__text">
                <b>{name}</b>
                <span>{about}</span>
              </span>
              <Button
                variant="secondary"
                aria-label={`Play ${name}`}
                onClick={() => playLaunchSound(id)}
              >
                Play
              </Button>
            </li>
          ))}
        </ul>

        <h3 className="sh-lab__h">Sounds</h3>
        <ul className="sh-lab__items">
          {SOUND_IDS.map((id) => (
            <li key={id} className="sh-lab__item">
              <span className="sh-lab__no">{SOUNDS[id].group.slice(0, 3)}</span>
              <span className="sh-lab__text">
                <b>{SOUNDS[id].name}</b>
                <span>{SOUNDS[id].about}</span>
              </span>
              <Button
                variant="secondary"
                aria-label={`Play ${SOUNDS[id].name}`}
                onClick={() =>
                  playSound(id, { sample: true, position: 3, score: 7 })
                }
              >
                Play
              </Button>
            </li>
          ))}
        </ul>
      </div>
    </SettingsSection>
  )
}
