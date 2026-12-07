/**
 * The only door to Anime.js. It is reserved for four moments (favourite/add feedback, TV focus
 * spring, achievement unlock, first-launch logo); everything else uses 120/180 ms CSS
 * transitions. Anime.js is loaded the first time a moment actually animates.
 *
 * Guard: with reduce-motion (app setting, or Windows' unless the user chose "Off"), performance
 * mode or a game running, a request applies its final state at once and Anime.js is never
 * loaded. Animations already running jump to their final state as soon as one of those turns on.
 */

export interface MotionConditions {
  reduceMotion: boolean
  performanceMode: boolean
  gameRunning: boolean
  /** Settings › Reduce motion: Off. Windows' reduce-motion preference is not followed. */
  ignoreSystem: boolean
}

/** The end state of a moment. Transforms are listed separately so both paths compose them the same way. */
export interface MotionFinalState {
  opacity?: number
  translateX?: number | string
  translateY?: number | string
  scale?: number
  rotate?: number | string
  /** A reveal: `inset(...)` of the same shape at both ends, so it can be animated. */
  clipPath?: string
}

export interface MotionOptions {
  /** Milliseconds; defaults to the 180 ms motion token. */
  duration?: number
  delay?: number
  /** An Anime.js easing name, for example 'out(3)'. */
  ease?: string
}

type AnimeModule = typeof import('animejs')
type Running = { complete: () => unknown }

let conditions: MotionConditions = {
  reduceMotion: false,
  performanceMode: false,
  gameRunning: false,
  ignoreSystem: false,
}
let watchingSystem = false
let anime: Promise<AnimeModule> | null = null
const running = new Set<Running>()

export function setMotionConditions(next: Partial<MotionConditions>) {
  conditions = { ...conditions, ...next }
  // Windows' preference can change while the app runs.
  if (!watchingSystem && typeof window.matchMedia === 'function') {
    watchingSystem = true
    window
      .matchMedia('(prefers-reduced-motion: reduce)')
      .addEventListener?.('change', () => setMotionConditions({}))
  }
  // CSS transitions and animations (spinners, switches) follow the same guard through this
  // attribute, Windows' preference included, so "Off" can overrule it in one place.
  document.documentElement.dataset.motion = motionAllowed() ? 'on' : 'off'
  if (!motionAllowed()) {
    for (const animation of [...running]) animation.complete()
  }
}

/** Everything animating jumps to its end state now (a key press skips the first-launch logo). */
export function finishMotion() {
  for (const animation of [...running]) animation.complete()
}

export function getMotionConditions(): MotionConditions {
  return { ...conditions }
}

function prefersReducedMotion() {
  return (
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

export function motionAllowed() {
  return !(
    conditions.reduceMotion ||
    conditions.performanceMode ||
    conditions.gameRunning ||
    (!conditions.ignoreSystem && prefersReducedMotion())
  )
}

function length(value: number | string, unit: string) {
  return typeof value === 'number' ? `${value}${unit}` : value
}

/** Writes the final state as inline styles, the same way whichever path got there. */
export function applyFinalState(element: HTMLElement, final: MotionFinalState) {
  if (final.opacity !== undefined) element.style.opacity = String(final.opacity)
  if (final.clipPath !== undefined) element.style.clipPath = final.clipPath
  const transforms = [
    final.translateX === undefined
      ? null
      : `translateX(${length(final.translateX, 'px')})`,
    final.translateY === undefined
      ? null
      : `translateY(${length(final.translateY, 'px')})`,
    final.scale === undefined ? null : `scale(${final.scale})`,
    final.rotate === undefined
      ? null
      : `rotate(${length(final.rotate, 'deg')})`,
  ].filter(Boolean)
  if (transforms.length > 0) element.style.transform = transforms.join(' ')
}

/**
 * Animates `element` to `final`, or applies `final` at once when motion is off.
 * Resolves when the element shows its final state.
 */
export async function animateTo(
  element: HTMLElement,
  final: MotionFinalState,
  options: MotionOptions = {},
): Promise<void> {
  if (!motionAllowed()) {
    applyFinalState(element, final)
    return
  }
  const { animate } = await (anime ??= import('animejs'))
  // Conditions may have changed while the module loaded (a game started, for example).
  if (!motionAllowed()) {
    applyFinalState(element, final)
    return
  }
  await new Promise<void>((resolve) => {
    let finished = false
    const animation: Running = animate(element, {
      ...final,
      duration: options.duration ?? 180,
      delay: options.delay ?? 0,
      ease: options.ease ?? 'out(3)',
      onComplete: () => {
        finished = true
        running.delete(animation)
        resolve()
      },
    })
    if (!finished) running.add(animation)
  })
  applyFinalState(element, final)
}
