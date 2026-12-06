import { animateTo, applyFinalState, motionAllowed } from './motion'

/**
 * The moments of the motion pass (D54). Every one is transform and opacity only, goes through
 * `animateTo` (so reduce motion, performance mode and a running game all make it instant, with
 * Anime.js never loaded), and settles on its final state.
 */

/** Fades an element in and lifts it `rise` px into place (route changes, first-load items). */
export async function riseIn(
  element: HTMLElement,
  { rise = 8, duration = 180, delay = 0 } = {},
) {
  if (!motionAllowed()) return
  element.style.opacity = '0'
  element.style.transform = `translateY(${rise}px)`
  await animateTo(element, { opacity: 1, translateY: 0 }, { duration, delay })
  // Nothing is left behind that would make this element a layer of its own.
  element.style.transform = ''
}

/** Fades elements in one after another (`step` ms apart, at most `cap` steps). */
export function staggerFade(
  elements: Iterable<HTMLElement>,
  { step = 20, cap = 12, duration = 180 } = {},
) {
  if (!motionAllowed()) return
  let index = 0
  for (const element of elements) {
    element.style.opacity = '0'
    void animateTo(
      element,
      { opacity: 1 },
      { duration, delay: Math.min(index, cap) * step },
    ).then(() => {
      element.style.opacity = ''
    })
    index += 1
  }
}

/** A dialog arriving: 0.96 → 1 with a fade. */
export async function scaleIn(element: HTMLElement, { duration = 180 } = {}) {
  if (!motionAllowed()) return
  element.style.opacity = '0'
  element.style.transform = 'scale(0.96)'
  await animateTo(element, { opacity: 1, scale: 1 }, { duration })
  element.style.transform = ''
}

/**
 * A side panel arriving from the right edge (D60): 40 px to the left and a fade, 220 ms. Instant
 * with reduced motion, performance mode or a running game, like every moment here.
 */
export async function slideInFromRight(
  element: HTMLElement,
  { duration = 220 } = {},
) {
  if (!motionAllowed()) return
  element.style.opacity = '0'
  element.style.transform = 'translateX(40px)'
  await animateTo(element, { opacity: 1, translateX: 0 }, { duration })
  element.style.transform = ''
  element.style.opacity = ''
}

/** A short swell and settle, for a status colour that just changed (a backup finished). */
export async function pulse(element: HTMLElement, { to = 1.06 } = {}) {
  if (!motionAllowed()) return
  await animateTo(element, { scale: to }, { duration: 140, ease: 'out(2)' })
  await animateTo(element, { scale: 1 }, { duration: 220 })
  element.style.transform = ''
}

/**
 * The favourite star: a pop and a burst of six dots that fly out and fade. The dots are made
 * here and removed again; nothing is left in the page.
 */
export async function popStar(star: HTMLElement) {
  if (!motionAllowed()) return
  const parent = star.parentElement
  const dots: HTMLElement[] = []
  if (parent) {
    for (let index = 0; index < 6; index += 1) {
      const dot = document.createElement('span')
      dot.setAttribute('aria-hidden', 'true')
      dot.className = 'sh-burst-dot'
      parent.appendChild(dot)
      dots.push(dot)
    }
  }
  const radius = 16
  const flights = dots.map((dot, index) => {
    const angle = (index / 6) * Math.PI * 2 - Math.PI / 2
    return animateTo(
      dot,
      {
        translateX: Math.cos(angle) * radius,
        translateY: Math.sin(angle) * radius,
        scale: 0.3,
        opacity: 0,
      },
      { duration: 380 },
    ).then(() => dot.remove())
  })
  await animateTo(star, { scale: 1.3 }, { duration: 110, ease: 'out(2)' })
  await animateTo(star, { scale: 1 }, { duration: 170 })
  star.style.transform = ''
  await Promise.all(flights)
}

/** The TV focus spring: 1.09 then settling at the steady 1.06 (260 ms in all). */
export async function focusSpring(element: HTMLElement) {
  if (!motionAllowed()) {
    applyFinalState(element, { scale: 1.06 })
    return
  }
  await animateTo(element, { scale: 1.09 }, { duration: 110, ease: 'out(2)' })
  await animateTo(element, { scale: 1.06 }, { duration: 150 })
}

/** Focus leaves a tile: back to its normal size. */
export async function focusRelease(element: HTMLElement) {
  await animateTo(element, { scale: 1 }, { duration: 140 })
  element.style.transform = ''
}
