import { useLayoutEffect, type RefObject } from 'react'
import { playSound } from '@/features/sound/engine'
import { rememberTvView } from './tv-return'
import {
  animateTo,
  getMotionConditions,
  motionAllowed,
} from '@/features/motion/motion'

/**
 * D57 (board 51): opening a game on TV. Press A: the card dips to 0.97 (90 ms), the other cards fade
 * and drop 28 px staggered outward from it (18 ms apart, 220 ms), its art grows to fill the screen
 * (FLIP, 450 ms, cubic-bezier .2,.8,.2,1, from 120 ms), the game's name flies to the hero title
 * (from 150 ms), the details rise 14 px and fade in 60 ms apart (from 480 ms) and focus springs
 * onto Play at 800 ms, only now able to start the game. B plays it back at 1.25 speed and the card
 * keeps focus. Studio, which lists games, fades the other rows without dropping them.
 *
 * Transform and opacity only, everything through the motion guard (no loops, no timers; each beat is
 * a delay on its own animation). With reduced motion or performance mode the page crossfades in
 * 150 ms; while a game runs it just opens.
 */

type Mode = 'full' | 'fade' | 'instant'

interface Rect {
  x: number
  y: number
  w: number
  h: number
}

interface OpenRecord {
  gameId: string
  mode: Mode
  /** When A was pressed (performance.now). */
  at: number
  art: Rect
  title: Rect | null
  overlay: HTMLElement | null
  list: boolean
  /** A portrait cover: it is never stretched or cropped into the wide hero (the hero is revealed instead). */
  portrait: boolean
}

const EASE = 'cubicBezier(.2,.8,.2,1)'
const FLIP_MS = 450
const ARRIVE_MS = 480
const SPRING_MS = 800

let record: OpenRecord | null = null
/** Until this moment (performance.now) A does nothing: Play is always one more deliberate press. */
let lockedUntil = 0
/** The last open, kept so B can play it back into the card. */
let last: {
  gameId: string
  art: Rect
  list: boolean
  portrait: boolean
} | null = null

export function openLocked() {
  return performance.now() < lockedUntil
}

function rectOf(element: Element | null): Rect | null {
  if (!element) return null
  const r = element.getBoundingClientRect()
  return r.width > 0 && r.height > 0
    ? { x: r.left, y: r.top, w: r.width, h: r.height }
    : null
}

function mode(): Mode {
  const conditions = getMotionConditions()
  if (conditions.gameRunning) return 'instant'
  return motionAllowed() ? 'full' : 'fade'
}

/** The art as a picture that outlives its tile (the tile's image address dies with the tile). */
function snapshot(img: HTMLImageElement, rect: Rect): HTMLCanvasElement | null {
  try {
    if (!img.complete || img.naturalWidth === 0) return null
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(rect.w * 2)
    canvas.height = Math.round(rect.h * 2)
    const context = canvas.getContext('2d')
    if (!context) return null
    const scale = Math.max(
      canvas.width / img.naturalWidth,
      canvas.height / img.naturalHeight,
    )
    const w = img.naturalWidth * scale
    const h = img.naturalHeight * scale
    context.drawImage(
      img,
      (canvas.width - w) / 2,
      (canvas.height - h) / 2,
      w,
      h,
    )
    return canvas
  } catch {
    return null
  }
}

function stage() {
  return document.querySelector<HTMLElement>('.tv-canvas, .tv-shell')
}

/**
 * `inset(...)` of a card's rectangle inside the element that is revealed from it, in that element's
 * own pixels (the TV canvas is scaled, so screen pixels are divided by its scale).
 */
function insetOf(card: Rect, element: HTMLElement) {
  const box = rectOf(element) ?? rectOf(stage())
  if (!box) return null
  const scale = element.offsetWidth > 0 ? box.w / element.offsetWidth : 1
  const px = (value: number) =>
    `${Math.max(0, value / (scale || 1)).toFixed(1)}px`
  return `inset(${px(card.y - box.y)} ${px(box.x + box.w - (card.x + card.w))} ${px(box.y + box.h - (card.y + card.h))} ${px(card.x - box.x)} round 14px)`
}

function overlayFor(art: Rect, picture: HTMLCanvasElement | null) {
  const element = document.createElement('div')
  element.className = 'tv-open-overlay'
  element.setAttribute('aria-hidden', 'true')
  Object.assign(element.style, {
    left: `${art.x}px`,
    top: `${art.y}px`,
    width: `${art.w}px`,
    height: `${art.h}px`,
  })
  if (picture) {
    picture.className = 'tv-open-overlay__picture'
    element.appendChild(picture)
  }
  document.body.appendChild(element)
  return element
}

/**
 * Called when A is pressed on a game's card. `go` opens the game's page; the motion is arranged
 * around it. Returns after it has started (it does not wait for the motion to end).
 */
export function openGame(card: HTMLElement, gameId: string, go: () => void) {
  if (openLocked()) return
  playSound('openGame')
  // B comes back to this screen, row and tile.
  rememberTvView(gameId)
  const how = mode()
  if (how !== 'full') {
    record = {
      gameId,
      mode: how,
      at: performance.now(),
      art: { x: 0, y: 0, w: 0, h: 0 },
      title: null,
      overlay: null,
      list: false,
      portrait: false,
    }
    go()
    return
  }
  // A row of the Inspector has no picture of its own: the one beside the list is the card.
  const artElement =
    card.querySelector<HTMLElement>(
      '.tv-cover__art, .tv-landscape__art, .tv-list-row__art, .tv-store-tile__art',
    ) ?? document.querySelector<HTMLElement>('.tv-inspector__art')
  const art = rectOf(artElement) ?? rectOf(card)
  const canvasRect = rectOf(stage())
  if (!art || !canvasRect) {
    record = {
      gameId,
      mode: 'instant',
      at: performance.now(),
      art: art ?? { x: 0, y: 0, w: 0, h: 0 },
      title: null,
      overlay: null,
      list: false,
      portrait: false,
    }
    go()
    return
  }
  const list =
    card.classList.contains('tv-list-row') ||
    card.classList.contains('tv-inspector__row')
  const title = rectOf(
    card.querySelector(
      '.tv-cover__title, .tv-list-row__title, .tv-landscape__title',
    ),
  )
  const image = card.querySelector('img')
  const overlay = overlayFor(art, image ? snapshot(image, art) : null)
  if (artElement) artElement.style.visibility = 'hidden'
  const at = performance.now()
  const portrait = art.h > art.w * 1.1
  record = { gameId, mode: 'full', at, art, title, overlay, list, portrait }
  last = { gameId, art, list, portrait }
  lockedUntil = at + SPRING_MS + 400

  // The art grows to cover the screen, centred: one uniform scale, so nothing is stretched.
  const scale = Math.max(canvasRect.w / art.w, canvasRect.h / art.h)
  const toX = canvasRect.x - art.x + (canvasRect.w - art.w * scale) / 2
  const toY = canvasRect.y - art.y + (canvasRect.h - art.h * scale) / 2
  overlay.style.transformOrigin = '0 0'

  // The other cards leave, staggered outward from this one.
  const others = [
    ...document.querySelectorAll<HTMLElement>('[data-game-id]'),
  ].filter(
    (element) =>
      element !== card && !card.contains(element) && !element.contains(card),
  )
  const all = [...document.querySelectorAll<HTMLElement>('[data-game-id]')]
  const from = Math.max(0, all.indexOf(card))
  const leaving = others.map((element) =>
    animateTo(element, list ? { opacity: 0 } : { opacity: 0, translateY: 28 }, {
      duration: 220,
      delay: 90 + Math.min(180, Math.abs(all.indexOf(element) - from) * 18),
      ease: EASE,
    }),
  )
  void (async () => {
    await animateTo(overlay, { scale: 0.97 }, { duration: 90, ease: EASE })
    if (portrait) {
      // A portrait cover is never stretched into the wide hero: it lifts a little and fades while the
      // hero is revealed from its rectangle (the page does that, under it).
      await animateTo(
        overlay,
        { translateY: -10, scale: 1.04, opacity: 0 },
        { duration: 320, delay: 30, ease: EASE },
      )
      return
    }
    await animateTo(
      overlay,
      { translateX: toX, translateY: toY, scale },
      { duration: FLIP_MS, delay: 30, ease: EASE },
    )
  })()
  // The page opens once the stage is clear (about when the details are due), under the overlay.
  void Promise.all(leaving).then(go)
  if (leaving.length === 0) go()
}

/** The record of the open that is bringing this game's page, taken once. */
function takeOpen(gameId: string): OpenRecord | null {
  if (!record || record.gameId !== gameId) return null
  const open = record
  record = null
  return open
}

/** The second half of the motion on the game page; returns what undoes it. */
function arrive(page: HTMLElement, open: OpenRecord): (() => void) | undefined {
  const play = page.querySelector<HTMLElement>(
    '.tv-hero-actions .sh-btn--primary',
  )
  if (open.mode !== 'full') {
    // A 150 ms crossfade (reduced motion, performance mode); nothing at all while a game runs.
    if (open.mode === 'fade') page.dataset.arrive = 'fade'
    return
  }
  page.dataset.opening = 'true'
  const elapsed = () => performance.now() - open.at
  const backdrop = page.querySelector<HTMLElement>('.tv-backdrop')
  const title = page.querySelector<HTMLElement>('.tv-hero-title')
  const rise = [
    '.tv-hero-meta',
    '.tv-details__summary',
    '.tv-hero-actions',
    '.tv-details__tabs',
    '.tv-details__panel',
  ]
    .map((selector) => page.querySelector<HTMLElement>(selector))
    .filter((element): element is HTMLElement => !!element)
  // A portrait cover: the hero is shown at once but clipped to the card's rectangle, and the clip
  // grows to the whole screen. Nothing is stretched; only the window onto the hero opens.
  const reveal = open.portrait && backdrop ? insetOf(open.art, backdrop) : null
  if (backdrop && reveal) {
    backdrop.style.clipPath = reveal
    void animateTo(
      backdrop,
      { clipPath: 'inset(0px 0px 0px 0px round 0px)' },
      { duration: FLIP_MS, delay: Math.max(0, 150 - elapsed()), ease: EASE },
    ).then(() => {
      backdrop.style.clipPath = ''
    })
  } else if (backdrop) backdrop.style.opacity = '0'
  for (const element of rise) {
    element.style.opacity = '0'
    element.style.transform = 'translateY(14px)'
  }
  // The name flies from the card's corner to the hero, growing with the art.
  const to = rectOf(title)
  if (title && open.title && to) {
    const scale = Math.max(0.2, Math.min(1, open.title.w / to.w))
    title.style.transformOrigin = '0 0'
    title.style.transform = `translateX(${open.title.x - to.x}px) translateY(${open.title.y - to.y}px) scale(${scale})`
    void animateTo(
      title,
      { translateX: 0, translateY: 0, scale: 1 },
      { duration: FLIP_MS, delay: Math.max(0, 150 - elapsed()), ease: EASE },
    ).then(() => {
      title.style.transform = ''
      title.style.transformOrigin = ''
    })
  }
  rise.forEach((element, index) => {
    void animateTo(
      element,
      { opacity: 1, translateY: 0 },
      {
        duration: 260,
        delay: Math.max(0, ARRIVE_MS - elapsed()) + index * 60,
        ease: EASE,
      },
    ).then(() => {
      element.style.opacity = ''
      element.style.transform = ''
    })
  })
  // The art has landed: the real background shows through where the card's picture was.
  const landed = Math.max(0, 120 + 30 + FLIP_MS - elapsed())
  if (backdrop && !reveal)
    void animateTo(
      backdrop,
      { opacity: 1 },
      { duration: 160, delay: landed },
    ).then(() => {
      backdrop.style.opacity = ''
    })
  if (open.overlay)
    void animateTo(
      open.overlay,
      { opacity: 0 },
      // A portrait cover is already fading (it lifts and fades on its own): both fades are kept.
      { duration: 160, delay: landed, composition: 'none' },
    ).then(() => open.overlay?.remove())
  // Focus lands on Play at 800 ms with a short spring; only now does A start the game.
  if (play) {
    void (async () => {
      await animateTo(
        play,
        { scale: 0.9 },
        { duration: 1, delay: Math.max(0, SPRING_MS - elapsed() - 1) },
      )
      delete page.dataset.opening
      play.focus()
      await animateTo(play, { scale: 1.08 }, { duration: 160, ease: EASE })
      await animateTo(play, { scale: 1 }, { duration: 160, ease: EASE })
      play.style.transform = ''
      lockedUntil = 0
    })()
  } else {
    delete page.dataset.opening
    lockedUntil = 0
  }
  // If the page never opens (the game vanished), the overlay must not stay.
  return () => {
    open.overlay?.remove()
    delete page.dataset.opening
  }
}

/**
 * The game page, on arrival: plays the second half of the motion. `section` is the page, which holds
 * the backdrop, the title, the details and Play.
 */
export function useOpenArrival(
  gameId: string | undefined,
  section: RefObject<HTMLElement | null>,
  ready: boolean,
) {
  useLayoutEffect(() => {
    const page = section.current
    if (!page || !gameId || !ready) return
    const open = takeOpen(gameId)
    if (!open) return
    return arrive(page, open)
  }, [gameId, ready, section])
}

/**
 * B on a game's page: the art shrinks back into its card at 1.25 speed and the card gets focus
 * again. `back` goes back one step. Returns false when there is nothing to play back (the caller
 * goes back at once).
 */
export function closeGame(page: HTMLElement | null, back: () => void): boolean {
  if (!last || !page || mode() !== 'full') return false
  const target = last
  const backdrop = page.querySelector<HTMLElement>('.tv-backdrop')
  const stageRect = rectOf(stage())
  const art = rectOf(backdrop)
  if (!stageRect || !art) return false
  lockedUntil = performance.now() + 600
  if (target.portrait && backdrop) {
    // The way back is the reveal played backwards: the window onto the hero closes onto the card.
    const close = insetOf(target.art, backdrop)
    if (close) {
      const parts = [
        '.tv-hero-meta',
        '.tv-details__summary',
        '.tv-hero-actions',
        '.tv-details__tabs',
        '.tv-details__panel',
        '.tv-hero-title',
      ]
        .map((selector) => page.querySelector<HTMLElement>(selector))
        .filter((element): element is HTMLElement => !!element)
      for (const element of parts)
        void animateTo(
          element,
          { opacity: 0, translateY: 14 },
          { duration: 160, ease: EASE },
        )
      backdrop.style.clipPath = 'inset(0px 0px 0px 0px round 0px)'
      void (async () => {
        await animateTo(
          backdrop,
          { clipPath: close },
          { duration: FLIP_MS / 1.25, ease: EASE },
        )
        back()
        lockedUntil = 0
        document
          .querySelector<HTMLElement>(`[data-game-id="${target.gameId}"]`)
          ?.focus()
      })()
      return true
    }
  }
  const overlay = overlayFor(stageRect, null)
  overlay.classList.add('tv-open-overlay--back')
  const image = backdrop?.querySelector('img') ?? null
  if (image) {
    const picture = snapshot(image, {
      x: 0,
      y: 0,
      w: stageRect.w,
      h: stageRect.h,
    })
    if (picture) {
      picture.className = 'tv-open-overlay__picture'
      overlay.appendChild(picture)
    }
  }
  overlay.style.transformOrigin = '0 0'
  const scale = Math.min(target.art.w / stageRect.w, target.art.h / stageRect.h)
  const toX =
    target.art.x - stageRect.x + (target.art.w - stageRect.w * scale) / 2
  const toY =
    target.art.y - stageRect.y + (target.art.h - stageRect.h * scale) / 2
  const duration = FLIP_MS / 1.25
  const parts = [
    '.tv-hero-meta',
    '.tv-details__summary',
    '.tv-hero-actions',
    '.tv-details__tabs',
    '.tv-details__panel',
    '.tv-hero-title',
  ]
    .map((selector) => page.querySelector<HTMLElement>(selector))
    .filter((element): element is HTMLElement => !!element)
  for (const element of parts)
    void animateTo(
      element,
      { opacity: 0, translateY: 14 },
      { duration: 160, ease: EASE },
    )
  if (backdrop) backdrop.style.visibility = 'hidden'
  void (async () => {
    await animateTo(
      overlay,
      { translateX: toX, translateY: toY, scale },
      { duration, ease: EASE },
    )
    back()
    // The library draws again behind the overlay; the card takes focus, then the overlay goes.
    await animateTo(overlay, { opacity: 0 }, { duration: 120, delay: 60 })
    overlay.remove()
    lockedUntil = 0
    document
      .querySelector<HTMLElement>(`[data-game-id="${target.gameId}"]`)
      ?.focus()
  })()
  return true
}
