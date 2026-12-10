import {
  after,
  animateFromTo,
  animateTo,
  animateValue,
  motionAllowed,
} from './motion'
import { playSound } from '@/features/sound/engine'

/**
 * Motion pack 3 (D66, moments 25 to 36 of dec6-pack/motion-pack-3.html). The same rules as packs 1
 * and 2: every function goes through the guard in `motion.ts` (the end state at once and Anime.js
 * never loaded with reduced motion, performance mode or a running game), only transform and opacity
 * move, and nothing keeps running once it has played. Moments 25 and 26 are the two that touch a
 * game: the splash runs just before it starts, the summary just after it ends.
 */

type Rect = { x: number; y: number; width: number; height: number }

const rectOf = (element: Element): Rect => {
  const box = element.getBoundingClientRect()
  return { x: box.left, y: box.top, width: box.width, height: box.height }
}

/** Runs `values` one after another on one property, `total` ms in all (a shake or a wobble). */
async function wobble(
  element: HTMLElement,
  property: 'rotate' | 'translateX',
  values: number[],
  total: number,
) {
  if (!motionAllowed()) return
  const step = total / values.length
  for (const value of values)
    await animateTo(
      element,
      { [property]: value },
      { duration: step, ease: 'outQuad' },
    )
  element.style.transform = ''
}

/** 28 · The magnifier of "Nothing matches" gives one gentle shake (380 ms). */
export function shakeIcon(icon: HTMLElement) {
  return wobble(icon, 'rotate', [-14, 12, -8, 5, 0], 380)
}

/** 28 · A form field with a wrong value shakes once (380 ms); its border colour is the caller's. */
export function shakeField(field: HTMLElement) {
  return wobble(field, 'translateX', [-6, 6, -4, 3, 0], 380)
}

/**
 * 25 · Launch splash: the cover zooms to the middle (420 ms), the art fills the screen (500 ms), the
 * title and "Starting…" fade in (360 ms) and the whole app dims away (420 ms) as the game opens.
 * `launch` runs at 620 ms, so the game is already starting while the splash plays; it runs at once
 * when motion is off. A key or a click skips the rest (the caller's `finishMotion`). D89: the game's
 * "running" status arrives while the splash is still on screen and used to finish it on the spot; every
 * step of it is `duringGame`, so it plays out (Reduce motion and performance mode still end it).
 */
export async function launchSplash(
  parts: { title: string; art: HTMLElement | null; cover: HTMLElement | null },
  launch: () => void,
) {
  // D67: the build-up before a game starts (silent while one runs, like every sound).
  playSound('launch')
  if (!motionAllowed()) {
    launch()
    return
  }
  const layer = document.createElement('div')
  layer.className = 'sh-splash'
  layer.setAttribute('aria-hidden', 'true')
  const art = document.createElement('div')
  art.className = 'sh-splash__art'
  if (parts.art) art.append(parts.art.cloneNode(true))
  const words = document.createElement('div')
  words.className = 'sh-splash__words'
  const name = document.createElement('div')
  name.className = 'sh-splash__title'
  name.textContent = parts.title
  const line = document.createElement('div')
  line.className = 'sh-splash__line'
  line.textContent = 'Starting…'
  words.append(name, line)
  const dim = document.createElement('div')
  dim.className = 'sh-splash__dim'
  layer.append(art, words, dim)
  let cover: HTMLElement | null = null
  if (parts.cover) {
    const from = rectOf(parts.cover)
    cover = parts.cover.cloneNode(true) as HTMLElement
    cover.className += ' sh-splash__cover'
    cover.style.cssText = `position:fixed;left:${from.x}px;top:${from.y}px;width:${from.width}px;height:${from.height}px;margin:0`
    layer.append(cover)
    const toX = window.innerWidth / 2 - (from.x + from.width / 2)
    const toY = window.innerHeight / 2 - (from.y + from.height / 2)
    void animateTo(
      cover,
      { translateX: toX, translateY: toY, scale: 1.25 },
      { duration: 420, ease: 'inOutCubic', duringGame: true },
    ).then(() =>
      animateTo(
        cover!,
        { opacity: 0, scale: 1.6 },
        { duration: 320, duringGame: true },
      ),
    )
  }
  document.body.appendChild(layer)
  try {
    void animateFromTo(
      art,
      { opacity: 0, scale: 1.08 },
      { opacity: 1, scale: 1 },
      { duration: 500, delay: 380, ease: 'outCubic', duringGame: true },
    )
    void animateFromTo(
      words,
      { opacity: 0, translateY: 10 },
      { opacity: 1, translateY: 0 },
      { duration: 360, delay: 620, ease: 'outQuad', duringGame: true },
    )
    after(620, launch)
    await animateFromTo(
      dim,
      { opacity: 0 },
      { opacity: 1 },
      { duration: 420, delay: 1150, ease: 'inQuad', duringGame: true },
    )
    await animateTo(layer, { opacity: 0 }, { duration: 300, duringGame: true })
  } finally {
    layer.remove()
  }
}

export interface SessionParts {
  card: HTMLElement
  hours: HTMLElement | null
  minutes: HTMLElement | null
  backup: HTMLElement | null
  unlocked: Iterable<HTMLElement>
  totalMinutes: number
}

/**
 * 26 · Session summary: the card slides in (420 ms), the time played counts up (700 ms), the backup
 * line appears and the achievements unlocked this session appear one by one (180 ms apart).
 */
export async function playSessionSummary(parts: SessionParts) {
  const { card, hours, minutes, backup, unlocked, totalMinutes } = parts
  const write = (value: number) => {
    if (hours) hours.textContent = String(Math.floor(value / 60))
    if (minutes) minutes.textContent = String(Math.round(value) % 60)
  }
  if (!motionAllowed()) {
    write(totalMinutes)
    return
  }
  const list = [...unlocked]
  if (backup) backup.style.opacity = '0'
  for (const item of list) item.style.opacity = '0'
  void animateFromTo(
    card,
    { opacity: 0, translateY: -30 },
    { opacity: 1, translateY: 0 },
    { duration: 420, ease: 'outBack(1.3)' },
  ).then(() => {
    card.style.transform = ''
  })
  void animateValue(0, totalMinutes, write, {
    duration: 700,
    delay: 250,
    ease: 'outExpo',
  })
  if (backup)
    void animateFromTo(
      backup,
      { opacity: 0, translateX: -8 },
      { opacity: 1, translateX: 0 },
      { duration: 260, delay: 700 },
    )
  list.forEach((item, index) => {
    void animateFromTo(
      item,
      { opacity: 0, translateX: -14, scale: 0.96 },
      { opacity: 1, translateX: 0, scale: 1 },
      { duration: 320, delay: 900 + index * 180, ease: 'outBack' },
    ).then(() => {
      item.style.transform = ''
    })
  })
}

/**
 * 27 · The cover dragged onto a collection: while it is carried it follows the pointer (set at once, it
 * is input, not animation); on drop it shrinks into the collection (420 ms), the count pops and
 * the collection lights up; let go anywhere else and it springs back (300 ms).
 */
export function carryStart(ghost: HTMLElement) {
  void animateTo(ghost, { scale: 1.06, rotate: -4 }, { duration: 160 })
}

export async function dropInto(
  ghost: HTMLElement,
  from: { x: number; y: number },
  target: HTMLElement,
  bump: () => void,
) {
  if (!motionAllowed()) {
    ghost.remove()
    bump()
    return
  }
  const to = rectOf(target)
  const box = rectOf(ghost)
  try {
    after(380, bump)
    await animateTo(
      ghost,
      {
        translateX: to.x + to.width - 30 - box.x,
        translateY: to.y + 4 - box.y,
        scale: 0.15,
        opacity: 0,
      },
      { duration: 420, ease: 'inBack' },
    )
    void from
    await animateTo(target, { scale: 1.04 }, { duration: 120 })
    await animateTo(target, { scale: 1 }, { duration: 200 })
    target.style.transform = ''
  } finally {
    ghost.remove()
  }
}

export async function springBack(
  ghost: HTMLElement,
  home: { x: number; y: number },
) {
  if (!motionAllowed()) {
    ghost.remove()
    return
  }
  const box = rectOf(ghost)
  try {
    await animateTo(
      ghost,
      {
        translateX: home.x - box.x,
        translateY: home.y - box.y,
        scale: 1,
        rotate: 0,
      },
      { duration: 300, ease: 'outBack' },
    )
  } finally {
    ghost.remove()
  }
}

/** 29 · One burst of confetti in the theme's colours (46 bits, about 1.2 s), then none left. */
export async function confetti(
  origin: { x: number; y: number },
  colours: string[],
) {
  if (!motionAllowed()) return
  const bits = Array.from({ length: 46 }, (_, index) => {
    const bit = document.createElement('span')
    bit.setAttribute('aria-hidden', 'true')
    bit.className = 'sh-confetti'
    bit.style.cssText = `position:fixed;left:${origin.x}px;top:${origin.y}px;width:${4 + Math.random() * 5}px;height:${7 + Math.random() * 7}px;border-radius:2px;background:${colours[index % colours.length]};pointer-events:none;z-index:90`
    document.body.appendChild(bit)
    return bit
  })
  try {
    await Promise.all(
      bits.map(async (bit) => {
        const angle = Math.random() * Math.PI * 2
        const speed = 90 + Math.random() * 140
        const rise = Math.sin(angle) * speed - 60
        const fall = 200 + Math.random() * 60
        const turn = Math.random() * 720 - 360
        void animateTo(
          bit,
          { translateX: Math.cos(angle) * speed, rotate: turn },
          { duration: 1200, ease: 'outQuad' },
        )
        await animateTo(
          bit,
          { translateY: rise },
          { duration: 500, ease: 'outQuad' },
        )
        void animateTo(bit, { opacity: 0 }, { duration: 300, delay: 400 })
        await animateTo(
          bit,
          { translateY: fall },
          { duration: 700, ease: 'inQuad' },
        )
      }),
    )
  } finally {
    bits.forEach((bit) => bit.remove())
  }
}

/**
 * 30 · Library ready (onboarding finale): the covers found form a wall, the camera zooms into it and
 * the real library is there. `done` runs when the wall has gone (at once when motion is off).
 */
export async function libraryReady(
  parts: { wall: HTMLElement; tiles: HTMLElement[]; title: HTMLElement | null },
  done: () => void,
) {
  const { wall, tiles, title } = parts
  if (!motionAllowed()) {
    done()
    return
  }
  tiles.forEach((tile, index) => {
    void animateFromTo(
      tile,
      { opacity: 0, scale: 0.6 },
      { opacity: 1, scale: 1 },
      {
        duration: 300,
        delay: Math.abs(index - tiles.length / 2) * 18,
        ease: 'outBack',
      },
    )
  })
  if (title)
    void animateFromTo(
      title,
      { opacity: 0, translateY: 8 },
      { opacity: 1, translateY: 0 },
      { duration: 300, delay: 300 },
    )
  await animateTo(
    wall,
    { scale: 2.6, opacity: 0 },
    { duration: 600, delay: 1100, ease: 'inCubic' },
  )
  if (title) void animateTo(title, { opacity: 0 }, { duration: 200 })
  done()
}

/** 31 · Glass: the blurred art behind the panels moves a few pixels against the mouse (500 ms). */
export function parallax(
  layer: HTMLElement,
  at: { x: number; y: number } | null,
) {
  if (!motionAllowed()) return
  void animateTo(
    layer,
    at
      ? { translateX: -at.x * 22, translateY: -at.y * 16 }
      : { translateX: 0, translateY: 0 },
    { duration: at ? 500 : 600, ease: 'outQuad' },
  )
}

/**
 * 32 · Settings page slide: the new page slides in from the direction of the item picked (down the
 * list is up from below), 260 ms; the active bar glides to the new row (260 ms).
 */
export function slideSettingsPage(page: HTMLElement, direction: 1 | -1) {
  if (!motionAllowed()) return
  void animateFromTo(
    page,
    { opacity: 0, translateY: direction * 40 },
    { opacity: 1, translateY: 0 },
    { duration: 260, delay: 60, ease: 'outExpo' },
  ).then(() => {
    page.style.opacity = ''
    page.style.transform = ''
  })
}

/**
 * 33 · Shadow Mode opens: the art fades up (500 ms), the tabs drop in (320 ms), the title rises
 * (360 ms) and the games cascade in from the left (320 ms, 45 ms apart); focus lands on the first.
 */
export function openShadowMode(parts: {
  art: HTMLElement | null
  tabs: HTMLElement | null
  title: HTMLElement | null
  tiles: Iterable<HTMLElement>
}) {
  if (!motionAllowed()) return
  const { art, tabs, title, tiles } = parts
  if (art)
    void animateFromTo(
      art,
      { opacity: 0, scale: 1.06 },
      { opacity: 1, scale: 1 },
      { duration: 500, ease: 'outCubic' },
    ).then(() => {
      art.style.opacity = ''
      art.style.transform = ''
    })
  if (tabs)
    void animateFromTo(
      tabs,
      { opacity: 0, translateY: -16 },
      { opacity: 1, translateY: 0 },
      { duration: 320, delay: 120, ease: 'outQuad' },
    ).then(() => {
      tabs.style.opacity = ''
      tabs.style.transform = ''
    })
  if (title)
    void animateFromTo(
      title,
      { opacity: 0, translateY: 14 },
      { opacity: 1, translateY: 0 },
      { duration: 360, delay: 220, ease: 'outQuad' },
    ).then(() => {
      title.style.opacity = ''
      title.style.transform = ''
    })
  ;[...tiles].slice(0, 12).forEach((tile, index) => {
    void animateFromTo(
      tile,
      { opacity: 0, translateX: -24 },
      { opacity: 1, translateX: 0 },
      { duration: 320, delay: 320 + index * 45, ease: 'outQuad' },
    ).then(() => {
      tile.style.opacity = ''
      tile.style.transform = ''
    })
  })
}

let lastStack: Rect | null = null

/** 34 · The stack that was opened: remembered, so its covers can fly into the grid of the collection. */
export function rememberStack(stack: Element | null) {
  lastStack = stack ? rectOf(stack) : null
}

/** 34 · A collection opens in Shadow Mode: the stack fans out and its covers fly into the grid (480 ms, 45 ms apart). */
export function fanIntoGrid(tiles: Iterable<HTMLElement>) {
  const from = lastStack
  lastStack = null
  if (!motionAllowed() || !from) return
  ;[...tiles].slice(0, 12).forEach((tile, index) => {
    const to = rectOf(tile)
    void animateFromTo(
      tile,
      {
        translateX: from.x + from.width / 2 - (to.x + to.width / 2),
        translateY: from.y + from.height / 2 - (to.y + to.height / 2),
        rotate: ((index % 3) - 1) * 7,
        scale: from.width / to.width,
        opacity: 1,
      },
      { translateX: 0, translateY: 0, rotate: 0, scale: 1, opacity: 1 },
      { duration: 480, delay: 150 + index * 45, ease: 'inOutCubic' },
    ).then(() => {
      tile.style.transform = ''
    })
  })
}

/** 35 · Sleep or Restart confirmed: the screen dims to black (600 ms) with a small line, instead of vanishing. */
let fadeLayer: HTMLElement | null = null

/** The dim is taken away again (the command failed, so the screen is still needed). */
export function clearFade() {
  fadeLayer?.remove()
  fadeLayer = null
}

export async function fadeToBlack(text: string) {
  if (!motionAllowed()) return
  clearFade()
  const layer = document.createElement('div')
  fadeLayer = layer
  layer.className = 'sh-fade-black'
  layer.setAttribute('aria-hidden', 'true')
  const line = document.createElement('span')
  line.textContent = text
  layer.append(line)
  document.body.appendChild(layer)
  void animateFromTo(
    line,
    { opacity: 0 },
    { opacity: 1 },
    { duration: 400, delay: 400 },
  )
  await animateFromTo(
    layer,
    { opacity: 0 },
    { opacity: 1 },
    { duration: 600, ease: 'inQuad' },
  )
  // The layer stays until the PC sleeps or the app closes; it is removed if neither happens.
  after(6000, () => {
    layer.remove()
    if (fadeLayer === layer) fadeLayer = null
  })
}

/**
 * 36 · The pad went away: the hint bar folds away (220 ms, 40 ms apart) and a small card drops in
 * (360 ms); the card leaves again (260 ms) when the pad is back or after a while.
 */
export function padGone(hints: Iterable<HTMLElement>, card: HTMLElement) {
  if (!motionAllowed()) return
  ;[...hints].forEach((hint, index) => {
    void animateTo(
      hint,
      { opacity: 0, translateY: 10 },
      { duration: 220, delay: index * 40 },
    )
  })
  void animateFromTo(
    card,
    { opacity: 0, translateY: -20 },
    { opacity: 1, translateY: 0 },
    { duration: 360, delay: 200, ease: 'outBack' },
  )
}

export async function padBack(hints: Iterable<HTMLElement>, card: HTMLElement) {
  if (!motionAllowed()) return
  void animateTo(card, { opacity: 0, translateY: -10 }, { duration: 260 })
  ;[...hints].forEach((hint, index) => {
    void animateFromTo(
      hint,
      { opacity: 0, translateY: 10 },
      { opacity: 1, translateY: 0 },
      { duration: 260, delay: 100 + index * 40 },
    ).then(() => {
      hint.style.opacity = ''
      hint.style.transform = ''
    })
  })
}
