import {
  after,
  animateFromTo,
  animateTo,
  animateValue,
  applyFinalState,
  motionAllowed,
} from './motion'

/**
 * Motion pack 2 (D66, moments 14 to 24 of dec6-pack/motion-pack-2.html). The same rules as pack 1:
 * every function goes through the guard in `motion.ts` (final state at once, Anime.js never loaded,
 * with reduced motion, performance mode or a running game), only transform and opacity move (and
 * `stroke-dashoffset` for line drawings), and nothing keeps running once it has played.
 */

type Rect = { x: number; y: number; width: number; height: number }

const rectOf = (element: Element): Rect => {
  const box = element.getBoundingClientRect()
  return { x: box.left, y: box.top, width: box.width, height: box.height }
}

/** Where the cover on the library grid was when it was pressed, so it can be flown home again. */
let lastCover: {
  gameId: string
  rect: Rect
  /** The cover as a picture of its own, or null when the tile had no decoded cover to take (D78). */
  picture: HTMLCanvasElement | null
  radius: string
  at: number
} | null = null

/**
 * D78: the pressed cover is taken as a picture of its own, from the image the tile has already decoded.
 * A copy of the tile's markup pointed at the tile's image address, which is let go with the tile: the
 * flight then showed a broken-image icon and empty frames. A picture has no address to lose. Null when
 * the tile has no decoded cover (a title tile, or a cover still on its way); the page then crossfades.
 */
function coverPicture(art: HTMLElement, rect: Rect): HTMLCanvasElement | null {
  // A landscape tile draws its picture in `.sh-landscape__image` (or a cover over a blurred copy): never the blurred one.
  const img =
    art.querySelector<HTMLImageElement>(
      '.sh-landscape__image img, .sh-landscape__cover img',
    ) ?? art.querySelector('img')
  if (!img || !img.complete || img.naturalWidth === 0) return null
  try {
    const canvas = document.createElement('canvas')
    // Twice the tile's size: the copy grows to the page's art on the way.
    canvas.width = Math.max(1, Math.round(rect.width * 2))
    canvas.height = Math.max(1, Math.round(rect.height * 2))
    const context = canvas.getContext('2d')
    if (!context) return null
    // object-fit: cover, as the tile draws it.
    const scale = Math.max(
      canvas.width / img.naturalWidth,
      canvas.height / img.naturalHeight,
    )
    const width = img.naturalWidth * scale
    const height = img.naturalHeight * scale
    context.drawImage(
      img,
      (canvas.width - width) / 2,
      (canvas.height - height) / 2,
      width,
      height,
    )
    return canvas
  } catch {
    return null
  }
}

/** The grid keeps a picture of the pressed cover: the grid is gone by the time the page opens. */
export function rememberCover(gameId: string, element: HTMLElement | null) {
  sweepGhosts()
  if (!element) {
    lastCover = null
    return
  }
  const rect = rectOf(element)
  lastCover = {
    gameId,
    rect,
    picture: coverPicture(element, rect),
    radius: getComputedStyle(element).borderRadius,
    at: Date.now(),
  }
}

/** Every flying copy is marked, so that none can be left on the page (D78). */
const GHOST = 'data-cover-ghost'
function sweepGhosts() {
  for (const ghost of document.querySelectorAll(`[${GHOST}]`)) ghost.remove()
}

/**
 * 14 · Cover ↔ game page (D94). There is no box on the game page for the cover to land in: the page's art
 * is a wide banner behind its words. So the cover copy grows from its tile to the height of that banner, in
 * the middle of it, and dissolves while the banner's own art fades in under it (480 ms); going back, the
 * cover rises out of the banner (the page that is leaving stays as a copy and fades over the library, which
 * is already drawn because it stays mounted under a game's page) and shrinks into its own tile (420 ms).
 */
function heroPose(page: Element, start: Rect) {
  const to = rectOf(page)
  return {
    translateX: to.x + to.width / 2 - (start.x + start.width / 2),
    translateY: to.y + to.height / 2 - (start.y + start.height / 2),
    scale: Math.max(1, to.height / Math.max(1, start.height)),
  }
}

/** A flying copy of the cover picture: a canvas of its own, never an image that has to be loaded. */
function coverCopy(start: Rect, picture: HTMLCanvasElement, radius: string) {
  const copy = document.createElement('canvas')
  copy.width = picture.width
  copy.height = picture.height
  copy.getContext('2d')?.drawImage(picture, 0, 0)
  copy.setAttribute('aria-hidden', 'true')
  copy.setAttribute(GHOST, '')
  copy.style.cssText = `position:fixed;left:${start.x}px;top:${start.y}px;width:${start.width}px;height:${start.height}px;margin:0;border-radius:${radius};pointer-events:none;z-index:70;transform-origin:center;box-shadow:0 14px 34px rgb(0 0 0 / 50%)`
  document.body.appendChild(copy)
  // Whatever happens to the animation, the copy does not outlive its flight by more than a moment.
  after(2000, () => copy.remove())
  return copy
}

/** A copy of the page that is leaving, laid over where it was: it fades away over what is under it (D94). */
function pageGhost(route: HTMLElement) {
  const main = route.parentElement ?? route
  const frame = rectOf(main)
  const ghost = document.createElement('div')
  ghost.setAttribute('aria-hidden', 'true')
  ghost.setAttribute(GHOST, '')
  ghost.style.cssText = `position:fixed;left:${frame.x}px;top:${frame.y}px;width:${frame.width}px;height:${frame.height}px;margin:0;overflow:hidden;pointer-events:none;z-index:60;background:var(--sh-background)`
  const copy = route.cloneNode(true) as HTMLElement
  // The copy is not the page: no ids twice, and the page's own scroll is kept.
  copy.removeAttribute('id')
  copy.querySelectorAll('[id]').forEach((node) => node.removeAttribute('id'))
  copy.style.cssText += `;position:absolute;left:0;top:0;width:${rectOf(route).width}px;transform:translateY(${-main.scrollTop}px)`
  ghost.appendChild(copy)
  document.body.appendChild(ghost)
  after(2000, () => ghost.remove())
  return ghost
}

/** No cover to fly: the page's art fades in instead (the cover is not ready, or there is none). */
async function crossfade(page: Element, simple = false) {
  const element = page as HTMLElement
  try {
    await animateFromTo(
      element,
      { opacity: 0 },
      { opacity: 1 },
      // Performance mode keeps this plain fade (it is not the flight).
      { duration: 260, ease: 'outQuad', duringPerformance: simple },
    )
  } finally {
    element.style.opacity = ''
  }
}

export async function flyCoverIn(gameId: string, page: Element) {
  // Only for a page opened from the cover just pressed, not one reached some other way later. Reduced motion,
  // performance mode and a running game: the page just opens (the library under it is already drawn).
  if (lastCover?.gameId !== gameId || Date.now() - lastCover.at > 3000) return
  // Performance mode: the plain fade only, no flying copy. Reduce motion, or a running game: the page just opens.
  if (!motionAllowed()) {
    if (motionAllowed(false, true)) return crossfade(page, true)
    return
  }
  sweepGhosts()
  const { rect, picture, radius } = lastCover
  if (!picture) return crossfade(page)
  const copy = coverCopy(rect, picture, radius)
  // The page's own art fades in under the copy while the copy grows into it and dissolves.
  void crossfade(page)
  try {
    await Promise.all([
      animateFromTo(
        copy,
        { translateX: 0, translateY: 0, scale: 1 },
        heroPose(page, rect),
        { duration: 480, ease: 'inOutCubic' },
      ),
      animateTo(copy, { opacity: 0 }, { duration: 260, delay: 220 }),
    ])
  } finally {
    copy.remove()
  }
}

/**
 * Back from a game's page: the page that is leaving stays as a copy and fades over the library (which is
 * already there, mounted), and the cover shrinks out of the page's art into its own tile. Everything that
 * needs the page as it is now is taken before this returns its first answer, because the caller goes back
 * the moment it has called this.
 */
export async function flyCoverHome(gameId: string, page: Element) {
  if (!motionAllowed() || lastCover?.gameId !== gameId) return
  sweepGhosts()
  const { rect, picture, radius } = lastCover
  // The page that is leaving is the one the hero art belongs to (the hidden library has a route of its own).
  const route = page.closest<HTMLElement>('.sh-route')
  const ghost = route ? pageGhost(route) : null
  // The tile where it is now (the library has not moved, but the window may have been resized).
  const tile = Array.from(
    document.querySelectorAll<HTMLElement>('.sh-shell__body [data-flip]'),
  ).find((element) => element.dataset.flip === gameId)
  const art = tile?.querySelector<HTMLElement>('.sh-art, .sh-landscape')
  const target = art ? rectOf(art) : rect
  const copy = picture ? coverCopy(target, picture, radius) : null
  const pose = heroPose(page, target)
  try {
    const motions: Promise<unknown>[] = []
    if (ghost)
      motions.push(
        animateTo(ghost, { opacity: 0 }, { duration: 360, delay: 60 }),
      )
    if (copy)
      motions.push(
        animateFromTo(
          copy,
          { ...pose, opacity: 0 },
          { translateX: 0, translateY: 0, scale: 1, opacity: 1 },
          { duration: 420, ease: 'inOutCubic' },
        ),
      )
    await Promise.all(motions)
  } finally {
    copy?.remove()
    ghost?.remove()
  }
}

/** 15 · Hold ≡: the ring fills in `ms` (linear) and, if let go early, runs back in 260 ms. */
export function fillHoldRing(circle: SVGElement, ms: number, length = 226) {
  if (!motionAllowed()) return
  circle.style.strokeDasharray = String(length)
  void animateFromTo(
    circle,
    { strokeDashoffset: length },
    { strokeDashoffset: 0 },
    { duration: ms, ease: 'linear' },
  )
}

export async function releaseHoldRing(circle: SVGElement, length = 226) {
  if (!motionAllowed()) {
    circle.style.strokeDashoffset = String(length)
    return
  }
  await animateTo(
    circle,
    { strokeDashoffset: length },
    { duration: 260, ease: 'outQuad' },
  )
}

/** 15 · The power menu that the full ring opens: it scales up (240 ms) and its rows follow. */
export function openPowerMenu(menu: HTMLElement, items: Iterable<HTMLElement>) {
  if (!motionAllowed()) return
  void animateFromTo(
    menu,
    { opacity: 0, scale: 0.94 },
    { opacity: 1, scale: 1 },
    { duration: 240, ease: 'outBack' },
  ).then(() => {
    menu.style.opacity = ''
    menu.style.transform = ''
  })
  ;[...items].forEach((item, index) => {
    void animateFromTo(
      item,
      { opacity: 0, translateY: 6 },
      { opacity: 1, translateY: 0 },
      { duration: 220, delay: index * 40 },
    ).then(() => {
      item.style.opacity = ''
      item.style.transform = ''
    })
  })
}

/** 17 · Search results slide in one after another, 240 ms with a 30 ms step. */
export function staggerResults(results: Iterable<HTMLElement>, cap = 8) {
  if (!motionAllowed()) return
  ;[...results].slice(0, cap).forEach((result, index) => {
    void animateFromTo(
      result,
      { opacity: 0, translateY: 8 },
      { opacity: 1, translateY: 0 },
      { duration: 240, delay: index * 30, ease: 'outQuad' },
    ).then(() => {
      result.style.opacity = ''
      result.style.transform = ''
    })
  })
}

/** 18 · A sale badge counts from 0 to the real discount, 600 ms; the old price strikes through. */
export async function countDiscount(
  badge: HTMLElement,
  percent: number,
  { index = 0 } = {},
) {
  const text = badge.firstChild
  if (!text || percent <= 0) return
  await animateValue(
    0,
    percent,
    (value) => {
      if (text.isConnected) text.nodeValue = `−${Math.round(value)}%`
    },
    { duration: 600, delay: index * 120, ease: 'outExpo' },
  )
}

/** 19 · An empty state: its line drawing draws itself (700 ms), then the text and button fade up. */
export function drawEmptyIcon(
  strokes: Iterable<SVGGeometryElement>,
  texts: Iterable<HTMLElement>,
) {
  if (!motionAllowed()) return
  for (const stroke of strokes) {
    const length =
      typeof stroke.getTotalLength === 'function' ? stroke.getTotalLength() : 0
    if (!length) continue
    stroke.style.strokeDasharray = String(length)
    void animateFromTo(
      stroke,
      { strokeDashoffset: length },
      { strokeDashoffset: 0 },
      { duration: 700, ease: 'inOutQuad' },
    )
  }
  ;[...texts].forEach((text, index) => {
    void animateFromTo(
      text,
      { opacity: 0, translateY: 6 },
      { opacity: 1, translateY: 0 },
      { duration: 300, delay: 450 + index * 80 },
    ).then(() => {
      text.style.opacity = ''
      text.style.transform = ''
    })
  })
}

/** 21 · A controller was connected: the hint bar's buttons pop in one by one (320 ms, 70 ms apart). */
export function popHints(hints: Iterable<HTMLElement>) {
  if (!motionAllowed()) return
  ;[...hints].forEach((hint, index) => {
    void animateFromTo(
      hint,
      { opacity: 0, scale: 0.6 },
      { opacity: 1, scale: 1 },
      { duration: 320, delay: index * 70, ease: 'outBack(1.8)' },
    ).then(() => {
      hint.style.opacity = ''
      hint.style.transform = ''
    })
  })
}

/**
 * 22 · A tile that leaves (hidden, removed, filtered out) folds away: it shrinks to 0.6 and fades in
 * 200 ms. `element` is the tile as it was; it is put back where it was only to be folded, and removed.
 */
export async function foldAway(
  element: HTMLElement,
  container: HTMLElement,
  at: Rect,
) {
  if (!motionAllowed()) return
  const origin = rectOf(container)
  element.style.cssText += `;position:absolute;left:${at.x - origin.x + container.scrollLeft}px;top:${at.y - origin.y + container.scrollTop}px;width:${at.width}px;height:${at.height}px;margin:0;pointer-events:none;transform:none`
  element.setAttribute('aria-hidden', 'true')
  element.removeAttribute('data-flip')
  // Only a picture of it from here on: it cannot take focus, and nothing takes it for the game.
  element.setAttribute('inert', '')
  for (const one of [
    element,
    ...element.querySelectorAll<HTMLElement>('[data-game-id]'),
  ])
    one.removeAttribute('data-game-id')
  container.appendChild(element)
  try {
    await animateFromTo(
      element,
      { scale: 1, opacity: 1 },
      { scale: 0.6, opacity: 0 },
      { duration: 200, ease: 'inQuad' },
    )
  } finally {
    element.remove()
  }
}

/**
 * 23 · A new collection: the chosen covers fly together to its place and fan out into a stack, 420 ms
 * each 70 ms apart, then fan (rotate −9° to 9°) in 300 ms.
 */
export async function fanCovers(sources: HTMLElement[], target: HTMLElement) {
  if (!motionAllowed() || sources.length === 0) return
  const to = rectOf(target)
  const copies = sources.slice(0, 3).map((source) => {
    const from = rectOf(source)
    const copy = source.cloneNode(true) as HTMLElement
    copy.setAttribute('aria-hidden', 'true')
    copy.style.cssText = `position:fixed;left:${to.x}px;top:${to.y}px;width:${to.width}px;height:${to.height}px;margin:0;pointer-events:none;z-index:70;transform-origin:50% 100%`
    document.body.appendChild(copy)
    return { copy, from }
  })
  try {
    await Promise.all(
      copies.map(async ({ copy, from }, index) => {
        await animateFromTo(
          copy,
          {
            translateX: from.x - to.x,
            translateY: from.y - to.y,
            scaleX: 1,
            scale: from.width / to.width,
          },
          { translateX: 0, translateY: 0, scale: 1 },
          { duration: 420, delay: index * 70, ease: 'inOutCubic' },
        )
        await animateTo(
          copy,
          { rotate: (index - 1) * 9, translateX: (index - 1) * 18 },
          { duration: 300, ease: 'outBack' },
        )
      }),
    )
    await animateTo(
      copies[0]!.copy,
      { opacity: 0 },
      { duration: 200, delay: 200 },
    )
  } finally {
    copies.forEach(({ copy }) => copy.remove())
  }
}

/**
 * 24 · Scan this PC finished: the turning arrow gives way to a check that draws (300 ms) and
 * "+N games" slides in (260 ms). While it scans the arrow turns through CSS `data-scanning`.
 */
export function scanFinished(parts: {
  arrow: SVGElement | null
  check: SVGElement | null
  added: HTMLElement | null
}) {
  const { arrow, check, added } = parts
  if (!motionAllowed()) {
    if (arrow) arrow.style.opacity = '0'
    if (check) applyFinalState(check, { opacity: 1, strokeDashoffset: 0 })
    if (added) added.style.opacity = '1'
    return
  }
  if (arrow) void animateTo(arrow, { opacity: 0 }, { duration: 120 })
  if (check) {
    check.style.strokeDasharray = '20'
    void animateFromTo(
      check,
      { opacity: 1, strokeDashoffset: 20 },
      { opacity: 1, strokeDashoffset: 0 },
      { duration: 300, ease: 'outQuad' },
    )
  }
  if (added)
    void animateFromTo(
      added,
      { opacity: 0, translateX: -8 },
      { opacity: 1, translateX: 0 },
      { duration: 260, delay: 120 },
    )
}

/** Runs `work` once, `ms` after now, and not at all when motion is off (for the end of a moment). */
export function afterMotion(ms: number, work: () => void) {
  if (!motionAllowed()) return
  after(ms, work)
}
