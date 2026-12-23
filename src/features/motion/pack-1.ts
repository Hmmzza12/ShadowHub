import { flushSync } from 'react-dom'
import { foldAway } from './pack-2'
import {
  after,
  animateFromTo,
  animateTo,
  animateValue,
  applyFinalState,
  motionAllowed,
  playFrames,
} from './motion'
import { atRest, between, intersect, ringBox, slides } from './ring-geometry'

/**
 * Motion pack 1 (D66, moments 1 to 13 of dec6-pack/motion-pack.html). Every function goes through
 * the guard in `motion.ts`: with reduce motion, performance mode or a running game it applies the
 * end state at once and Anime.js is never loaded. Only transform and opacity move; `clip-path` is
 * used by the theme reveal alone and `stroke-dashoffset` by SVG drawings. Nothing here loops or
 * keeps a timer running once it has played.
 */

type Rect = { x: number; y: number; width: number; height: number }

const rectOf = (element: Element): Rect => {
  const box = element.getBoundingClientRect()
  return { x: box.left, y: box.top, width: box.width, height: box.height }
}

/** 1 · Theme switch: the new theme opens as a circle from the card that was clicked, 650 ms. */
export async function revealTheme(
  origin: { x: number; y: number },
  change: () => void,
) {
  const root = document.documentElement
  const start = (
    document as Document & {
      startViewTransition?: (update: () => void) => {
        ready: Promise<void>
        finished: Promise<void>
      }
    }
  ).startViewTransition?.bind(document)
  if (!motionAllowed() || !start) {
    change()
    return
  }
  const radius = Math.hypot(
    Math.max(origin.x, window.innerWidth - origin.x),
    Math.max(origin.y, window.innerHeight - origin.y),
  )
  root.style.setProperty('--sh-reveal-x', `${origin.x}px`)
  root.style.setProperty('--sh-reveal-y', `${origin.y}px`)
  root.style.setProperty('--sh-reveal-r', '0px')
  root.dataset.reveal = 'on'
  const transition = start(change)
  try {
    await transition.ready
    await animateValue(
      0,
      radius,
      (value) => root.style.setProperty('--sh-reveal-r', `${value}px`),
      { duration: 650, ease: 'inOutCubic' },
    )
    await transition.finished
  } catch {
    // A skipped transition leaves the new theme in place already.
  } finally {
    delete root.dataset.reveal
    root.style.removeProperty('--sh-reveal-x')
    root.style.removeProperty('--sh-reveal-y')
    root.style.removeProperty('--sh-reveal-r')
  }
}

/** The art of a tile: the ring goes around the art alone. */
const artOf = (tile: HTMLElement) =>
  tile.querySelector<HTMLElement>('.tv-cover__art, .tv-landscape__art') ?? tile

/** How much the element is scaled by its own transform (the focus spring); 1 when it has none. */
function scaleOf(element: HTMLElement) {
  const match = /^matrix\(([^)]+)\)$/.exec(getComputedStyle(element).transform)
  const scale = match ? Number.parseFloat(match[1]!.split(',')[0]!) : 1
  return Number.isFinite(scale) && scale > 0 ? scale : 1
}

/** The ring a tile has once it has settled, where the tile is now (D74). */
const ringOf = (tile: HTMLElement): Rect => {
  const art = artOf(tile)
  return ringBox(atRest(rectOf(art), scaleOf(art)))
}

/** The part of the screen a tile can be seen in: the window, narrowed by every ancestor that clips it. */
function visibleAreaOf(tile: HTMLElement): Rect {
  let area: Rect = {
    x: 0,
    y: 0,
    width: window.innerWidth,
    height: window.innerHeight,
  }
  for (
    let node = tile.parentElement;
    node && node !== document.documentElement;
    node = node.parentElement
  ) {
    const { overflowX, overflowY } = getComputedStyle(node)
    const clips = (value: string) => value !== '' && value !== 'visible'
    if (clips(overflowX) || clips(overflowY))
      area = intersect(area, rectOf(node))
  }
  return area
}

/** The ring that is sliding now, if there is one: the newest move owns it (D74). */
let gliding: { ghost: HTMLElement; end: () => void } | null = null

/**
 * Ends the ring that is sliding now: its copy goes at once, and the tile it was heading for shows its own
 * ring. Called when the next move starts, and when focus leaves the tiles.
 */
export function cancelGlideRing() {
  gliding?.end()
}

/**
 * 2 · TV focus ring: the ring slides from the tile that lost focus to the one that has it, 260 ms with
 * a small overshoot. A copy does the sliding; the new tile's own ring (the real one, the one the ring
 * check looks at) is hidden while it travels and is there again when it lands, so one ring shows.
 *
 * D74: the copy is put where the tiles are *now*, and follows them: both ends are read again at every
 * step, so a scroll in the middle of the slide carries the ring along and it lands on the tile, never on
 * the place the tile was. It only slides between two tiles that are both wholly in view; a move that
 * scrolls a tile into view (or out of it) shows the tile's own ring, which moves with the tile. A new
 * move ends a slide that is still going, and starts from where that ring is: the last tile always ends
 * up with the ring, and nothing queues.
 */
export async function glideRing(from: HTMLElement, to: HTMLElement) {
  const flying = gliding ? rectOf(gliding.ghost) : null
  cancelGlideRing()
  if (!motionAllowed() || !to.isConnected) return
  const start = flying ?? (from.isConnected ? ringOf(from) : null)
  if (!start) return
  const target = visibleAreaOf(to)
  if (
    !slides(start, ringOf(to), {
      start: flying ? target : visibleAreaOf(from),
      end: target,
    })
  )
    return
  // The copy lives in the Shadow Mode canvas when there is one, so it is scaled with the tiles (the ring
  // is 6 px thick on the canvas, not on the screen) and cut where the canvas is cut.
  const canvas = to.closest<HTMLElement>('.tv-canvas')
  const frame = canvas ? rectOf(canvas) : { x: 0, y: 0, width: 1, height: 1 }
  const scale =
    canvas && canvas.offsetWidth > 0 ? frame.width / canvas.offsetWidth : 1
  const ghost = document.createElement('span')
  ghost.setAttribute('aria-hidden', 'true')
  ghost.className = 'sh-glide-ring'
  ghost.style.cssText = `position:${canvas ? 'absolute' : 'fixed'};left:0;top:0;pointer-events:none;z-index:60`
  ghost.style.borderRadius = getComputedStyle(artOf(to)).borderRadius
  const place = (box: Rect) => {
    ghost.style.width = `${box.width / scale}px`
    ghost.style.height = `${box.height / scale}px`
    ghost.style.transform = `translate(${(box.x - frame.x) / scale}px, ${(box.y - frame.y) / scale}px)`
  }
  place(start)
  ;(canvas ?? document.body).appendChild(ghost)
  // One ring on screen: the new tile's own waits until the copy has arrived on it.
  to.dataset.gliding = 'on'
  let over = false
  const end = () => {
    if (over) return
    over = true
    delete to.dataset.gliding
    ghost.remove()
    if (gliding?.ghost === ghost) gliding = null
  }
  gliding = { ghost, end }
  try {
    await animateValue(
      0,
      1,
      (progress) => {
        if (over) return
        if (!to.isConnected) return end()
        const origin = !flying && from.isConnected ? ringOf(from) : start
        place(between(origin, ringOf(to), progress))
      },
      { duration: 260, ease: 'outBack(1.4)' },
    )
  } finally {
    end()
  }
}

/**
 * 3 · The grid closes up or opens (FLIP): tiles that stay slide from where they were (420 ms, a 15 ms
 * stagger), tiles that arrive fade and grow in. `before` is the tiles' rectangles taken before the
 * change, by key; `after` is read here.
 */
export interface TileSnapshot {
  tiles: Map<string, Rect>
  /** The tiles themselves, so one that leaves can be folded away after it has been removed. */
  elements: Map<string, HTMLElement>
  scrollTop: number
  scrollLeft: number
}

/**
 * Rectangles are kept relative to the container's content, so scrolling does not spoil them. `scale` is how much
 * the container is drawn larger or smaller than its own layout pixels (Shadow Mode's canvas is scaled): the
 * rectangles are in layout pixels, which is what a transform on a tile moves by.
 */
function contentRect(container: HTMLElement, tile: Element, scale = 1): Rect {
  const box = rectOf(tile)
  const origin = rectOf(container)
  return {
    x: (box.x - origin.x) / scale + container.scrollLeft,
    y: (box.y - origin.y) / scale + container.scrollTop,
    width: box.width / scale,
    height: box.height / scale,
  }
}

/** How much a (possibly scaled) container is drawn larger than its layout size; 1 when it is not scaled. */
export function drawnScale(container: HTMLElement) {
  const width = container.offsetWidth
  return width > 0 ? rectOf(container).width / width || 1 : 1
}

export function snapshotTiles(container: HTMLElement): TileSnapshot {
  const scale = drawnScale(container)
  const tiles = new Map<string, Rect>()
  const elements = new Map<string, HTMLElement>()
  container.querySelectorAll<HTMLElement>('[data-flip]').forEach((tile) => {
    tiles.set(tile.dataset.flip!, contentRect(container, tile, scale))
    elements.set(tile.dataset.flip!, tile)
  })
  return {
    tiles,
    elements,
    scrollTop: container.scrollTop,
    scrollLeft: container.scrollLeft,
  }
}

export function reflowTiles(
  container: HTMLElement,
  before: TileSnapshot,
  { cap = 60 } = {},
) {
  if (!motionAllowed() || before.tiles.size === 0) return
  const scale = drawnScale(container)
  let moved = 0
  let entered = 0
  let left = 0
  const present = new Set<string>()
  container
    .querySelectorAll<HTMLElement>('[data-flip]')
    .forEach((tile) => present.add(tile.dataset.flip!))
  // Tiles that were on screen and are gone (hidden, removed, filtered out) fold away (D66 22).
  before.tiles.forEach((rect, key) => {
    const gone = before.elements.get(key)
    const seen =
      rect.y - before.scrollTop + rect.height > 0 &&
      rect.y - before.scrollTop < container.clientHeight + 1
    if (present.has(key) || !gone || gone.isConnected || !seen || left >= 24)
      return
    left += 1
    void foldAway(gone, container, {
      x: rect.x - before.scrollLeft + rectOf(container).x,
      y: rect.y - before.scrollTop + rectOf(container).y,
      width: rect.width,
      height: rect.height,
    })
  })
  container.querySelectorAll<HTMLElement>('[data-flip]').forEach((tile) => {
    const earlier = before.tiles.get(tile.dataset.flip!)
    if (!earlier) {
      if (entered >= cap) return
      void animateFromTo(
        tile,
        { opacity: 0, scale: 0.85 },
        { opacity: 1, scale: 1 },
        { duration: 300, delay: 120 + entered * 20, ease: 'outBack' },
      ).then(() => {
        tile.style.opacity = ''
        tile.style.transform = ''
      })
      entered += 1
      return
    }
    const now = contentRect(container, tile, scale)
    // What was on screen at (earlier - old scroll) is now at (now - current scroll).
    const dx = earlier.x - before.scrollLeft - (now.x - container.scrollLeft)
    const dy = earlier.y - before.scrollTop - (now.y - container.scrollTop)
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return
    if (moved >= cap) return
    void animateFromTo(
      tile,
      { translateX: dx, translateY: dy },
      { translateX: 0, translateY: 0 },
      { duration: 420, delay: moved * 15, ease: 'outExpo' },
    ).then(() => {
      tile.style.transform = ''
    })
    moved += 1
  })
}

/**
 * 4 · Play: the button dips, a fill runs across it, the cover pushes up a little and the label becomes
 * "Running" (the label itself is the caller's, set when `running` is called, 620 ms in).
 */
export async function playLaunch(parts: {
  button: HTMLElement
  fill: HTMLElement | null
  cover: HTMLElement | null
  running: () => void
}) {
  const { button, fill, cover, running } = parts
  if (!motionAllowed()) {
    running()
    return
  }
  void animateTo(button, { scale: 0.96 }, { duration: 110, ease: 'out(2)' })
    .then(() => animateTo(button, { scale: 1 }, { duration: 110 }))
    .then(() => {
      button.style.transform = ''
    })
  if (fill) {
    fill.style.transformOrigin = 'left'
    void animateFromTo(
      fill,
      { scaleX: 0, opacity: 1 },
      { scaleX: 1, opacity: 1 },
      { duration: 520, delay: 80, ease: 'inOutQuad' },
    ).then(() => animateTo(fill, { opacity: 0 }, { duration: 200 }))
  }
  if (cover) {
    void animateTo(
      cover,
      { scale: 1.05, translateY: -6 },
      { duration: 420, delay: 200, ease: 'outBack' },
    ).then(() =>
      animateTo(
        cover,
        { scale: 1, translateY: 0 },
        { duration: 380, delay: 80 },
      ).then(() => {
        cover.style.transform = ''
      }),
    )
  }
  await new Promise<void>((resolve) =>
    after(620, () => {
      running()
      resolve()
    }),
  )
}

/** The label of 4 arriving: rises 6 px and fades in, 260 ms. */
export function runningLabelIn(label: HTMLElement) {
  void animateFromTo(
    label,
    { opacity: 0, translateY: 6 },
    { opacity: 1, translateY: 0 },
    { duration: 260 },
  ).then(() => {
    label.style.transform = ''
    label.style.opacity = ''
  })
}

/**
 * 5 · Wishlist heart: it pops, a copy flies along a curve to the sidebar count (600 ms, shrinking),
 * and the count pops +1 and lights up for a moment. `landed` runs as the copy arrives.
 */
export async function flyHeart(
  heart: HTMLElement,
  target: HTMLElement | null,
  landed: () => void,
) {
  if (!motionAllowed() || !target) {
    landed()
    return
  }
  void animateTo(heart, { scale: 1.5 }, { duration: 160, ease: 'outBack' })
    .then(() => animateTo(heart, { scale: 1 }, { duration: 260 }))
    .then(() => {
      heart.style.transform = ''
    })
  const a = rectOf(heart)
  const b = rectOf(target)
  const dx = b.x + b.width / 2 - (a.x + a.width / 2)
  const dy = b.y + b.height / 2 - (a.y + a.height / 2)
  const copy = heart.cloneNode(true) as HTMLElement
  copy.setAttribute('aria-hidden', 'true')
  copy.style.cssText = `position:fixed;left:${a.x}px;top:${a.y}px;width:${a.width}px;height:${a.height}px;margin:0;pointer-events:none;z-index:80`
  document.body.appendChild(copy)
  const bend = Math.min(80, Math.abs(dx) / 3 + 24)
  // A quadratic curve: the path bows away from the straight line by `bend`.
  await animateValue(
    0,
    1,
    (t) => {
      const x = dx * t
      const y = dy * t - Math.sin(Math.PI * t) * bend
      applyFinalState(copy, {
        translateX: x,
        translateY: y,
        scale: 1 - 0.5 * t,
      })
    },
    { duration: 600, delay: 120, ease: 'inOutQuad' },
  )
  copy.remove()
  landed()
  await animateTo(target, { scale: 1.35 }, { duration: 140, ease: 'outBack' })
  await animateTo(target, { scale: 1 }, { duration: 220 })
  target.style.transform = ''
  target.dataset.lit = 'on'
  after(900, () => {
    delete target.dataset.lit
  })
}

/**
 * D90: Y on a Store game in Shadow Mode. The Store's tiles have no heart of their own (only a wishlisted one
 * shows a badge), so a heart lifts off the middle of the game's art and flies to the Wishlist tab, the way the
 * desktop's heart flies to the sidebar count. Laid over the page in the page's own pixels.
 */
export async function flyHeartOver(
  art: Element | null,
  target: HTMLElement | null,
  landed: () => void,
) {
  if (!art || !target || !motionAllowed()) {
    landed()
    return
  }
  const box = art.getBoundingClientRect()
  const size = Math.round(Math.min(box.width, box.height) * 0.3)
  const heart = document.createElement('span')
  heart.className = 'sh-fly-heart'
  heart.setAttribute('aria-hidden', 'true')
  heart.textContent = '♥'
  heart.style.cssText = `left:${box.left + (box.width - size) / 2}px;top:${box.top + (box.height - size) / 2}px;width:${size}px;height:${size}px;font-size:${size}px`
  document.body.appendChild(heart)
  try {
    await flyHeart(heart, target, landed)
  } finally {
    heart.remove()
  }
}

/** 6 · Onboarding: found games appear one after another and the counter ticks along. */
export function revealFound(
  tiles: Iterable<HTMLElement>,
  counter: (shown: number) => void,
) {
  const list = [...tiles]
  if (!motionAllowed()) {
    counter(list.length)
    return
  }
  list.forEach((tile, index) => {
    void animateFromTo(
      tile,
      { opacity: 0, translateY: -24, scale: 0.9 },
      { opacity: 1, translateY: 0, scale: 1 },
      { duration: 420, delay: index * 110, ease: 'outBack(1.3)' },
    ).then(() => {
      tile.style.transform = ''
      tile.style.opacity = ''
    })
    after(index * 110, () => counter(index + 1))
  })
}

/** 7 · A number counts up to its value, 700 ms, once; `index` staggers a row of them by 90 ms. */
export async function countUp(
  to: number,
  write: (value: number) => void,
  { index = 0, duration = 700, delay = 0 } = {},
) {
  await animateValue(0, to, (value) => write(Math.round(value)), {
    duration,
    delay: delay + index * 90,
    ease: 'outExpo',
  })
}

/**
 * 8 · Backup done: the shield fills from the bottom (520 ms), the check draws (260 ms, from 420 ms), and
 * the copies count goes +1 and pops (at 520 ms). It replaces the pulse of D54.
 */
export async function backupDone(parts: {
  level: SVGElement | HTMLElement | null
  check: SVGElement | null
  copies: HTMLElement | null
  bump: () => void
}) {
  const { level, check, copies, bump } = parts
  if (!motionAllowed()) {
    bump()
    return
  }
  if (level)
    void animateFromTo(
      level,
      { translateY: 28 },
      { translateY: 0 },
      { duration: 520, ease: 'outCubic' },
    )
  if (check) {
    const length = 14
    check.style.strokeDasharray = String(length)
    void animateFromTo(
      check,
      { strokeDashoffset: length },
      { strokeDashoffset: 0 },
      { duration: 260, delay: 420, ease: 'outQuad' },
    )
  }
  await new Promise<void>((resolve) =>
    after(520, () => {
      bump()
      resolve()
    }),
  )
  if (copies) {
    await animateTo(copies, { scale: 1.4 }, { duration: 140, ease: 'outBack' })
    await animateTo(copies, { scale: 1 }, { duration: 200 })
    copies.style.transform = ''
  }
}

/** How long the old page takes to go, and the new one to come in after it. */
const PAGE_OUT = 90
const PAGE_IN = 200
/** The page copy that is leaving carries this mark, so that none can be left on the screen. */
const PAGE_GHOST = 'data-page-ghost'
/** The new page's own arrival, ended by the next change. */
let arriving: Animation | null = null

/**
 * 9 · A page changes (LT / RT, or a tab pressed): the old page (the copy `leavePage` left, or `oldPage`) fades out
 * first, in 90 ms; then the new one fades in from 40 px on the side you moved towards, in 200 ms. The two are never
 * readable together. A new change ends the one before it.
 */
export function slideTab(
  oldPage: HTMLElement | null,
  newPage: HTMLElement | null,
  direction: 1 | -1,
) {
  arriving?.cancel()
  arriving = null
  const copy = document.querySelector<HTMLElement>(`[${PAGE_GHOST}]`)
  const old = oldPage ?? copy
  if (!motionAllowed()) {
    copy?.remove()
    return
  }
  const from = Number(old?.dataset.from ?? 1)
  if (old) {
    const going = playFrames(old, [{ opacity: from }, { opacity: 0 }], {
      duration: PAGE_OUT * from,
      easing: 'linear',
      fill: 'both',
    })
    if (old === copy)
      if (going)
        // Cancelled, the copy is still wanted: the next change goes on from it.
        going.finished.then(
          () => copy.remove(),
          () => undefined,
        )
      else copy.remove()
  }
  if (newPage)
    arriving = playFrames(
      newPage,
      [
        { opacity: 0, transform: `translateX(${direction * 40}px)` },
        { opacity: 1, transform: 'translateX(0)' },
      ],
      {
        duration: PAGE_IN,
        delay: old ? PAGE_OUT * from : 0,
        easing: 'cubic-bezier(0.2, 0.7, 0.2, 1)',
      },
    )
}

/**
 * D83: a page that is about to be replaced stays on the screen as a copy of itself, exactly as it was (its scrolled
 * lists, its focused tile), until `slideTab` fades it out. The copy cannot be reached, has none of the ids or
 * game marks of the page, and is removed when it has gone (and a moment later whatever happens).
 */
export function leavePage(page: HTMLElement | null) {
  const last = document.querySelector<HTMLElement>(`[${PAGE_GHOST}]`)
  if (!page?.parentElement || !motionAllowed()) {
    last?.remove()
    return
  }
  const look = getComputedStyle(page)
  const seen = look.opacity === '' ? 1 : Number(look.opacity)
  if (last && seen < 0.05) {
    // The page was not to be seen yet: what is on the screen is still the copy before it, and that one goes on.
    const left = getComputedStyle(last).opacity
    for (const animation of last.getAnimations?.() ?? []) animation.cancel()
    last.dataset.from = left
    last.style.opacity = left
    return
  }
  last?.remove()
  const originals = page.querySelectorAll<HTMLElement>('*')
  const scrolled: [number, number, number][] = []
  originals.forEach((one, index) => {
    if (one.scrollTop || one.scrollLeft)
      scrolled.push([index, one.scrollTop, one.scrollLeft])
  })
  const copy = page.cloneNode(true) as HTMLElement
  const copies = [...copy.querySelectorAll<HTMLElement>('*')]
  // A copy has no focus: the tile that had it keeps its size and its ring.
  const focused = document.activeElement
  if (focused instanceof HTMLElement && page.contains(focused))
    originals.forEach((one, index) => {
      if (!focused.contains(one)) return
      const { width, height, boxShadow, transform, background, outline } =
        getComputedStyle(one)
      Object.assign(copies[index]!.style, {
        width,
        height,
        boxShadow,
        transform,
        background,
        outline,
      })
    })
  copy.setAttribute('aria-hidden', 'true')
  copy.setAttribute('inert', '')
  copy.setAttribute(PAGE_GHOST, '')
  for (const marked of copy.querySelectorAll(
    '[id],[data-game-id],[data-focus-default],[data-cover-id],[data-store-key],[data-tv-view],[tabindex]',
  )) {
    for (const name of [
      'id',
      'data-game-id',
      'data-focus-default',
      'data-cover-id',
      'data-store-key',
      'data-tv-view',
      'tabindex',
    ])
      marked.removeAttribute(name)
  }
  copy.removeAttribute('id')
  copy.dataset.from = String(seen)
  Object.assign(copy.style, {
    pointerEvents: 'none',
    zIndex: '3',
    opacity: String(seen),
    transform: look.transform === 'none' ? '' : look.transform,
  })
  page.parentElement.insertBefore(copy, page.nextSibling)
  for (const [index, top, left] of scrolled) {
    copies[index]!.scrollTop = top
    copies[index]!.scrollLeft = left
  }
  // A trailer cannot be copied: its picture is under it.
  for (const film of copy.querySelectorAll('video')) film.remove()
  after(1500, () => copy.remove())
}

/**
 * The pill under the active tab glides from the old tab to the new one, 300 ms. A short-lived copy
 * does the gliding under the real tab, so every theme's own active-tab style stays as it is.
 */
/** The pill that is gliding now: the newest glide ends it, and a pill never outlives its glide (D83). */
let pillRun: { pill: HTMLElement; real: HTMLElement } | null = null

function endPill() {
  if (!pillRun) return
  delete pillRun.real.dataset.gliding
  pillRun.pill.remove()
  pillRun = null
}

export async function glidePill(
  nav: HTMLElement,
  from: Rect,
  to: Rect,
  /** The element that becomes active: it is drawn plainly while the copy travels, then takes over. */
  real: HTMLElement,
) {
  endPill()
  if (!motionAllowed()) return
  const origin = rectOf(nav)
  // The Shadow Mode canvas is drawn at a scale: rectangles are on the screen, the pill is placed in the
  // canvas's own pixels (placed in screen pixels it came to rest between the tabs).
  const canvas = nav.closest<HTMLElement>('.tv-canvas')
  const scale =
    canvas && canvas.offsetWidth > 0
      ? rectOf(canvas).width / canvas.offsetWidth
      : 1
  const px = (value: number) => value / (scale || 1)
  const colour = getComputedStyle(real).backgroundColor
  const plain = colour === 'rgba(0, 0, 0, 0)' || colour === 'transparent'
  const pill = document.createElement('span')
  pill.setAttribute('aria-hidden', 'true')
  pill.className = 'sh-tab-ghost'
  pill.style.cssText = `position:absolute;left:${px(to.x - origin.x)}px;top:${px(to.y - origin.y)}px;width:${px(to.width)}px;height:${px(to.height)}px;transform-origin:left center;pointer-events:none;z-index:0`
  pill.style.borderRadius = getComputedStyle(real).borderRadius
  // A theme whose active look is a line (Studio) gets a line; the others get their own fill.
  if (plain) pill.style.boxShadow = 'inset 0 -2px 0 var(--sh-accent)'
  else pill.style.background = colour
  nav.appendChild(pill)
  real.dataset.gliding = 'on'
  pillRun = { pill, real }
  // Whatever happens to the animation, the tab has its own look again a moment after the glide's end.
  after(700, () => {
    if (pillRun?.pill === pill) endPill()
  })
  try {
    await animateFromTo(
      pill,
      {
        translateX: px(from.x - to.x),
        scaleX: from.width / to.width,
        opacity: 1,
      },
      { translateX: 0, scaleX: 1, opacity: 1 },
      { duration: 300, ease: 'outExpo' },
    )
  } finally {
    if (pillRun?.pill === pill) endPill()
  }
}

/** The rectangle of an element, for `glidePill`. */
export const rectOfElement = rectOf

/** 10 · The art drifts in for 600 ms (1.08 → 1, 18 px) and then stays still; the title rises. */
export function driftArt(art: HTMLElement, title: HTMLElement | null) {
  if (!motionAllowed()) return
  void animateFromTo(
    art,
    { opacity: 0, scale: 1.08, translateX: -18 },
    { opacity: 1, scale: 1, translateX: 0 },
    { duration: 600, ease: 'outCubic' },
  ).then(() => {
    art.style.transform = ''
    art.style.opacity = ''
  })
  if (title)
    void animateFromTo(
      title,
      { opacity: 0, translateY: 10 },
      { opacity: 1, translateY: 0 },
      { duration: 380, ease: 'outQuad' },
    ).then(() => {
      title.style.transform = ''
      title.style.opacity = ''
    })
}

/**
 * 11 · Year in review: the old card swipes away to the left turning a little, the next one swipes in
 * from the right; the big number counts up. Backwards runs the other way.
 */
export function swipeStory(
  oldCard: HTMLElement | null,
  newCard: HTMLElement | null,
  direction: 1 | -1,
) {
  if (!motionAllowed()) return
  if (oldCard)
    void animateTo(
      oldCard,
      { translateX: -direction * 260, rotate: -direction * 8, opacity: 0 },
      { duration: 380, ease: 'inQuad' },
    )
  if (newCard)
    void animateFromTo(
      newCard,
      { translateX: direction * 260, rotate: direction * 8, opacity: 0 },
      { translateX: 0, rotate: 0, opacity: 1 },
      { duration: 480, delay: 60, ease: 'outExpo' },
    ).then(() => {
      newCard.style.transform = ''
      newCard.style.opacity = ''
    })
}

/**
 * 12 · Cover tilt (desktop hover): follows the pointer up to 8° and 7°, grows to 1.04, 220 ms; it
 * settles back in 420 ms. Only while the pointer moves; nothing runs at rest.
 */
const lastTilt = new WeakMap<HTMLElement, number>()

export function tiltCover(
  cover: HTMLElement,
  pointer: { x: number; y: number },
) {
  if (!motionAllowed()) return
  // A pointer reports far more often than a 220 ms move needs.
  const now = performance.now()
  if (now - (lastTilt.get(cover) ?? 0) < 50) return
  lastTilt.set(cover, now)
  const box = cover.getBoundingClientRect()
  const px = (pointer.x - box.left) / Math.max(1, box.width)
  const py = (pointer.y - box.top) / Math.max(1, box.height)
  cover.style.transformOrigin = 'center'
  void animateTo(
    cover,
    { rotateY: (px - 0.5) * 16, rotateX: (0.5 - py) * 14, scale: 1.04 },
    { duration: 220, ease: 'outQuad' },
  )
}

export function untiltCover(cover: HTMLElement) {
  lastTilt.delete(cover)
  if (!motionAllowed()) {
    cover.style.transform = ''
    return
  }
  void animateTo(
    cover,
    { rotateX: 0, rotateY: 0, scale: 1 },
    { duration: 420, ease: 'outBack' },
  ).then(() => {
    cover.style.transform = ''
  })
}

/**
 * 13 · The quick menu: the dim fades in (200 ms), the sheet slides in 240 px (220 ms) and the items
 * follow one by one (260 ms, 35 ms apart, from 120 ms).
 */
export function cascadeSheet(parts: {
  dim: HTMLElement | null
  sheet: HTMLElement
  items: Iterable<HTMLElement>
}) {
  if (!motionAllowed()) return
  const { dim, sheet, items } = parts
  if (dim)
    void animateFromTo(
      dim,
      { opacity: 0 },
      { opacity: 1 },
      { duration: 200 },
    ).then(() => {
      dim.style.opacity = ''
    })
  void animateFromTo(
    sheet,
    { translateX: 240 },
    { translateX: 0 },
    { duration: 220, ease: 'outExpo' },
  ).then(() => {
    sheet.style.transform = ''
  })
  // D84: the sections are on the sheet before it moves, and stay: the rows only settle in with a short
  // stagger. Starting them from nothing, 120 ms and more apart, opened the quick menu as an empty panel.
  ;[...items].forEach((item, index) => {
    void animateFromTo(
      item,
      { translateX: 16 },
      { translateX: 0 },
      { duration: 240, delay: index * 22, ease: 'outQuad' },
    ).then(() => {
      item.style.transform = ''
    })
  })
}

let pendingOrigin: { x: number; y: number } | null = null

/** A theme card was pressed: the reveal grows from its middle (or from the pointer). */
export function rememberThemeOrigin(event: {
  clientX: number
  clientY: number
  currentTarget: Element
}) {
  const box = event.currentTarget.getBoundingClientRect()
  pendingOrigin =
    event.clientX === 0 && event.clientY === 0
      ? { x: box.left + box.width / 2, y: box.top + box.height / 2 }
      : { x: event.clientX, y: event.clientY }
}

/** Where the reveal starts, once; null when the change did not come from a theme card. */
export function takeThemeOrigin() {
  const origin = pendingOrigin
  pendingOrigin = null
  return origin
}

/** Shows a saved appearance: as the circle reveal when a theme card asked for it, at once otherwise. */
export function replaceWithReveal<T>(replace: (next: T) => void, next: T) {
  const origin = takeThemeOrigin()
  if (!origin) {
    replace(next)
    return
  }
  void revealTheme(origin, () => flushSync(() => replace(next)))
}
