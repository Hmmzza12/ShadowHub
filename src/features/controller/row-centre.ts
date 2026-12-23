import { motionAllowed } from '@/features/motion/motion'

/**
 * A row of games that is moved along: what has focus goes from the left edge to the middle of the row, stays there
 * while the games slide under it, and moves on to the right when the row's end is in view. That is one rule: the row
 * scrolls so that the focused tile is in the middle, as far as it can scroll.
 *
 * The scroll follows a spring, so holding a direction is one even movement instead of a jump for each tile, and the
 * place is read again at every step, because tiles change width while they gain and lose focus.
 */
interface Slide {
  at: number
  speed: number
  frame: number
  time: number
  until: number
  item: HTMLElement
}

const slides = new WeakMap<HTMLElement, Slide>()

/** About how long the row takes to catch up with the focus, in seconds. */
const CATCH_UP = 0.13
/** Tiles take up to 380 ms to reach their size. */
const SETTLED = 480

/** The row `item` is in: the nearest box around it that scrolls sideways. */
export function rowOf(item: HTMLElement): HTMLElement | null {
  const edge = item.closest('.tv-canvas, dialog') ?? document.body
  for (
    let box = item.parentElement;
    box && box !== edge && edge.contains(box);
    box = box.parentElement
  )
    if (
      box.scrollWidth > box.clientWidth + 1 &&
      /auto|scroll/.test(getComputedStyle(box).overflowX)
    )
      return box
  return null
}

/** How far the row is scrolled when `item` is in its middle, within what it can scroll. */
export function centred(row: HTMLElement, item: HTMLElement) {
  const frame = row.getBoundingClientRect()
  const box = item.getBoundingClientRect()
  // Shadow Mode's canvas is drawn larger or smaller than its own pixels; scrolling counts in its own.
  const scale = row.offsetWidth > 0 ? frame.width / row.offsetWidth || 1 : 1
  const middle = (box.left + box.width / 2 - frame.left) / scale
  // The part of the row that is not under the fade on its left.
  const style = getComputedStyle(row)
  const left = parseFloat(style.scrollPaddingLeft) || 0
  const target = row.scrollLeft + middle - (left + row.clientWidth) / 2
  return Math.max(0, Math.min(target, row.scrollWidth - row.clientWidth))
}

/** One step of a spring that never swings past its end. */
export function follow(at: number, speed: number, target: number, dt: number) {
  const pull = 2 / CATCH_UP
  const x = pull * dt
  const decay = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x)
  const gap = at - target
  const step = (speed + pull * gap) * dt
  return {
    at: target + (gap + step) * decay,
    speed: (speed - pull * step) * decay,
  }
}

export function stopSlide(row: HTMLElement) {
  const slide = slides.get(row)
  if (slide) cancelAnimationFrame(slide.frame)
  slides.delete(row)
}

/** Moves the row so that `item`, which has just been given focus, comes to its middle. */
export function centreInRow(row: HTMLElement, item: HTMLElement) {
  if (!motionAllowed()) {
    stopSlide(row)
    row.scrollLeft = centred(row, item)
    return
  }
  const now = performance.now()
  const going = slides.get(row)
  if (going) {
    going.item = item
    going.until = now + SETTLED
    return
  }
  const slide: Slide = {
    at: row.scrollLeft,
    speed: 0,
    frame: 0,
    time: now,
    until: now + SETTLED,
    item,
  }
  slides.set(row, slide)
  const step = (time: number) => {
    if (!row.isConnected || !slide.item.isConnected) {
      slides.delete(row)
      return
    }
    // Something else moved the row (it was scrolled by hand, or it became shorter): go on from there.
    if (Math.abs(row.scrollLeft - slide.at) > 2) {
      slide.at = row.scrollLeft
      slide.speed = 0
    }
    const dt = Math.min(0.05, Math.max(0.001, (time - slide.time) / 1000))
    slide.time = time
    const target = centred(row, slide.item)
    const next = follow(slide.at, slide.speed, target, dt)
    const done = time > slide.until && Math.abs(next.at - target) < 0.5
    slide.at = done ? target : next.at
    slide.speed = next.speed
    row.scrollLeft = slide.at
    if (done) slides.delete(row)
    else slide.frame = requestAnimationFrame(step)
  }
  slide.frame = requestAnimationFrame(step)
}
