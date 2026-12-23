import { motionAllowed, playFrames } from '@/features/motion/motion'

/**
 * The tabs of a game's page in Shadow Mode (Overview, Achievements, Saves, News). `read` notes where things are just
 * before the page changes and `play` moves them from there to their new places, so that the title, the buttons and the
 * tabs glide when Achievements takes the room, the line glides to the new tab, and the content comes in from the side
 * you moved towards. Only moves and fades, run by the graphics card. A new change starts from what is on the screen at
 * that moment and ends the one before it: nothing waits and nothing is held back.
 */
const MS = 220
const PLAIN_MS = 200
const EASE = 'cubic-bezier(0.2, 0.7, 0.2, 1)'

const TITLE = '.tv-hero-title'
const COVER = '.tv-album__art'
/** Everything above the content; what a tab does without fades away and comes back. */
const TOP = [
  TITLE,
  '.tv-details__hero > .tv-hero-actions',
  '.tv-details__hero > .tv-hero-meta',
  '.tv-details__hero > .tv-details__summary',
  '.tv-orbit__eyebrow',
  '.tv-album__eyebrow',
  '.tv-album__art',
  '.tv-orbit__rings',
  '.tv-details__tabs',
].join(',')

interface Box {
  x: number
  y: number
  width: number
  /** The height of the letters or the logo, for the title only. */
  size: number
}
export interface TabPicture {
  boxes: Map<HTMLElement, Box>
  copies: Map<HTMLElement, HTMLElement>
  line: { x: number; width: number } | null
}

const running: Animation[] = []
let ghosts: HTMLElement[] = []

const matrix = (style: CSSStyleDeclaration) =>
  /^matrix\(([^)]+)\)$/.exec(style.transform)?.[1]?.split(',').map(Number) ?? [
    1, 0, 0, 1, 0, 0,
  ]

/** The canvas is drawn at a scale; everything here is in its own pixels. */
function measure(page: HTMLElement) {
  const origin = page.getBoundingClientRect()
  const scale = page.offsetWidth ? origin.width / page.offsetWidth : 1
  return (element: HTMLElement): Box | null => {
    const box = element.getBoundingClientRect()
    if (!box.width || !box.height) return null
    let size = 0
    if (element.matches(TITLE)) {
      const logo = element.querySelector('img')?.getBoundingClientRect().height
      const style = getComputedStyle(element)
      size = logo
        ? logo / scale
        : parseFloat(style.fontSize) * (matrix(style)[0] ?? 1)
    }
    return {
      x: (box.left - origin.left) / scale,
      y: (box.top - origin.top) / scale,
      width: box.width / scale,
      size,
    }
  }
}

const topOf = (page: HTMLElement) => [
  ...page.querySelectorAll<HTMLElement>(TOP),
]
const activeTab = (page: HTMLElement) =>
  page.querySelector<HTMLElement>('.tv-details__tab[aria-selected="true"]')

/** Where the line under the active tab is now, also in the middle of a glide. */
function lineOf(page: HTMLElement) {
  const tab = activeTab(page)
  if (!tab) return null
  const style = getComputedStyle(tab, '::after')
  const width = parseFloat(style.width)
  if (!width) return null
  const at = matrix(style)
  return {
    x: tab.offsetLeft + (parseFloat(style.left) || 0) + (at[4] ?? 0),
    width: width * (at[0] ?? 1),
  }
}

/** Just before the page changes. */
export function readTab(page: HTMLElement | null): TabPicture | null {
  if (!page || !motionAllowed()) return null
  const box = measure(page)
  const boxes: TabPicture['boxes'] = new Map()
  const copies: TabPicture['copies'] = new Map()
  for (const element of topOf(page)) {
    if (ghosts.includes(element)) continue
    const at = box(element)
    if (!at) continue
    boxes.set(element, at)
    if (element.matches(`${TITLE},.tv-hero-actions,.tv-details__tabs`)) continue
    const copy = element.cloneNode(true) as HTMLElement
    const style = getComputedStyle(element)
    copy.setAttribute('aria-hidden', 'true')
    copy.style.cssText += `;position:absolute;left:${at.x}px;top:${at.y}px;right:auto;bottom:auto;width:${at.width}px;margin:0;z-index:1;pointer-events:none`
    copy.style.setProperty('display', style.display, 'important')
    copies.set(element, copy)
  }
  return { boxes, copies, line: lineOf(page) }
}

/** The page has changed: everything goes from where it was to where it is. `direction` 1 is to the right. */
export function playTab(
  page: HTMLElement | null,
  was: TabPicture | null,
  direction: 1 | -1,
) {
  for (const animation of running.splice(0)) animation.cancel()
  for (const ghost of ghosts) ghost.remove()
  ghosts = []
  if (page) delete page.dataset.shifting
  if (!page || !was || !motionAllowed()) return
  const box = measure(page)
  // Read everything first, then animate: one layout, not one per part.
  const now = new Map(topOf(page).map((element) => [element, box(element)]))
  const line = lineOf(page)
  const play = (
    element: Element,
    frames: Keyframe[],
    options: KeyframeAnimationOptions,
  ) => {
    const animation = playFrames(element, frames, { easing: EASE, ...options })
    if (animation) running.push(animation)
    return animation
  }
  /** How far a part of the page has to travel: from this many pixels away to its place. */
  const travel = (selector: string): [number, number] => {
    for (const [element, to] of now) {
      const from = was.boxes.get(element)
      if (to && from && element.matches(selector))
        return [from.x - to.x, from.y - to.y]
    }
    return [0, 0]
  }
  // What appears or goes travels with what is beside it, so nothing crosses anything on the way: what is over the
  // buttons with the buttons, what is over the title with the title, and the content with the tabs above it.
  const title = [...now.keys()].find((element) => element.matches(TITLE))
  const beside = (element: HTMLElement, box: Box, titleBox?: Box | null) =>
    // The cover stands beside the title and stays where it is.
    element.matches(COVER)
      ? ([0, 0] as const)
      : titleBox && box.y < titleBox.y
        ? travel(TITLE)
        : travel('.tv-hero-actions')
  let shift: Animation | null = null
  for (const [element, to] of now) {
    const from = was.boxes.get(element)
    if (!to) continue
    if (!from) {
      const [x, y] = beside(element, to, title && now.get(title))
      play(
        element,
        [
          { opacity: 0, transform: `translate(${x}px, ${y}px)` },
          // The cover comes once the title has made room for it.
          { opacity: 0, offset: element.matches(COVER) ? 0.88 : 0.25 },
          { opacity: 1, transform: 'translate(0px, 0px)' },
        ],
        { duration: MS },
      )
      continue
    }
    const size = to.size && from.size ? from.size / to.size : 1
    const [x, y] = [from.x - to.x, from.y - to.y]
    if (Math.abs(x) < 1 && Math.abs(y) < 1 && Math.abs(size - 1) < 0.01)
      continue
    shift = play(
      element,
      [
        {
          transform: `translate(${x}px, ${y}px) scale(${size})`,
          transformOrigin: '0 0',
        },
        { transform: 'none', transformOrigin: '0 0' },
      ],
      { duration: MS },
    )
  }
  for (const [element, copy] of was.copies) {
    if (element.isConnected && now.get(element)) continue
    const at = was.boxes.get(element)!
    const [x, y] = beside(element, at, title && was.boxes.get(title))
    page.appendChild(copy)
    ghosts.push(copy)
    const going = play(
      copy,
      [
        { opacity: 1, transform: 'translate(0px, 0px)' },
        { opacity: 0, offset: element.matches(COVER) ? 0.2 : 0.35 },
        { opacity: 0, transform: `translate(${-x}px, ${-y}px)` },
      ],
      { duration: MS, fill: 'both' },
    )
    if (!going) copy.remove()
    else
      going.finished.then(
        () => copy.remove(),
        () => copy.remove(),
      )
  }
  if (shift) {
    // The hero is cut at its edge at rest; on the way its parts are outside it.
    page.dataset.shifting = ''
    const last = shift
    last.finished.then(
      () => delete page.dataset.shifting,
      () => undefined,
    )
  }
  const tab = activeTab(page)
  if (tab && line && was.line && line.width)
    play(
      tab,
      [
        {
          transform: `translateX(${was.line.x - line.x}px) scaleX(${was.line.width / line.width})`,
        },
        { transform: 'translateX(0) scaleX(1)' },
      ],
      { duration: MS, pseudoElement: '::after' },
    )
  const panel = page.querySelector('.tv-details__panel')
  const [, y] = travel('.tv-details__tabs')
  if (panel)
    play(
      panel,
      [
        { opacity: 0, transform: `translate(${direction * 40}px, ${y}px)` },
        { opacity: 1, transform: 'translate(0px, 0px)' },
      ],
      { duration: y ? MS : PLAIN_MS },
    )
}
