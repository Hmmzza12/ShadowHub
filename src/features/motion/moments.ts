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
  // Board 36: six dots fly out 50 px and fade in 350 ms.
  const radius = 50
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
      { duration: 350 },
    ).then(() => dot.remove())
  })
  // The pop is 1 → 1.35 → 1 in 300 ms; the star turns lime through the pressed state (CSS).
  await animateTo(star, { scale: 1.35 }, { duration: 120, ease: 'out(2)' })
  await animateTo(star, { scale: 1 }, { duration: 180 })
  star.style.transform = ''
  await Promise.all(flights)
}

/**
 * D90: Y on a game in Shadow Mode. The tile has no star of its own, so one pops over the middle of its art,
 * with the six dots of the favourite burst, and is gone. The layer is laid over the art in the page's own
 * pixels (not inside the scaled canvas), so it needs no scale of its own.
 */
export async function popFavoriteOver(art: Element | null) {
  if (!art || !motionAllowed()) return
  const box = art.getBoundingClientRect()
  const layer = document.createElement('span')
  layer.className = 'sh-fav-burst'
  layer.setAttribute('aria-hidden', 'true')
  layer.style.cssText = `left:${box.left}px;top:${box.top}px;width:${box.width}px;height:${box.height}px;font-size:${Math.round(Math.min(box.width, box.height) * 0.4)}px`
  const star = document.createElement('span')
  star.textContent = '★'
  layer.append(star)
  document.body.append(layer)
  try {
    await popStar(star)
  } finally {
    layer.remove()
  }
}

/**
 * The achievement unlock card (board 36): it slides in from the right in 420 ms (ease-out
 * cubic-bezier .2,.8,.2,1), the icon pops 0.6 → 1.15 → 1 in 300 ms and one shine sweeps across in
 * 500 ms. It stays 4 s (the toast's own timer) and leaves with a 180 ms fade. Instant otherwise.
 */
export async function unlockCard(
  card: HTMLElement,
  icon: HTMLElement | null,
  shine: HTMLElement | null,
) {
  if (!motionAllowed()) return
  card.style.opacity = '0'
  card.style.transform = 'translateX(48px)'
  const arrival = animateTo(
    card,
    { opacity: 1, translateX: 0 },
    { duration: 420, ease: 'cubicBezier(0.2, 0.8, 0.2, 1)' },
  )
  if (icon) {
    icon.style.transform = 'scale(0.6)'
    void animateTo(icon, { scale: 1.15 }, { duration: 160, ease: 'out(2)' })
      .then(() => animateTo(icon, { scale: 1 }, { duration: 140 }))
      .then(() => {
        icon.style.transform = ''
      })
  }
  if (shine) {
    shine.style.opacity = '1'
    shine.style.transform = 'translateX(-120%)'
    void animateTo(
      shine,
      { translateX: '120%' },
      { duration: 500, delay: 200 },
    ).then(() => {
      shine.style.opacity = '0'
      shine.style.transform = ''
    })
  }
  await arrival
  card.style.transform = ''
}

/**
 * The first-launch logo (board 36): the icon fades in and scales 0.8 → 1.04 → 1 with a −8° turn in
 * 700 ms, one soft glow pulses behind it, and the wordmark rises 12 px and fades in 400 ms after the
 * icon; about 1.2 s in all. `done` resolves when it has finished or was skipped. Instant when motion
 * is off (logo and text just appear).
 */
export async function logoReveal(parts: {
  icon: HTMLElement
  glow: HTMLElement | null
  word: HTMLElement | null
}) {
  const { icon, glow, word } = parts
  if (!motionAllowed()) return
  icon.style.opacity = '0'
  icon.style.transform = 'scale(0.8) rotate(-8deg)'
  if (word) {
    word.style.opacity = '0'
    word.style.transform = 'translateY(12px)'
  }
  if (glow) glow.style.opacity = '0'
  const steps: Promise<unknown>[] = [
    animateTo(
      icon,
      { opacity: 1, scale: 1.04, rotate: 0 },
      { duration: 460, ease: 'out(3)' },
    ).then(() => animateTo(icon, { scale: 1 }, { duration: 240 })),
  ]
  if (glow)
    steps.push(
      animateTo(glow, { opacity: 0.9, scale: 1.1 }, { duration: 420 }).then(
        () => animateTo(glow, { opacity: 0.35, scale: 1 }, { duration: 500 }),
      ),
    )
  if (word)
    steps.push(
      animateTo(
        word,
        { opacity: 1, translateY: 0 },
        { duration: 400, delay: 400 },
      ),
    )
  await Promise.all(steps)
  icon.style.transform = ''
  if (word) word.style.transform = ''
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
