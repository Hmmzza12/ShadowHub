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
  scaleX?: number
  scaleY?: number
  rotate?: number | string
  rotateX?: number
  rotateY?: number
  /** An SVG line drawing itself: the dash offset runs to 0. */
  strokeDashoffset?: number
  /** A CSS filter, such as `blur(8px)`; the same shape at both ends, so it can be animated. */
  filter?: string
  /** A reveal: `inset(...)` of the same shape at both ends, so it can be animated. */
  clipPath?: string
}

export interface MotionOptions {
  /** Milliseconds; defaults to the 180 ms motion token. */
  duration?: number
  delay?: number
  /** An Anime.js easing name, for example 'out(3)'. */
  ease?: string
  /**
   * D89: the launch splash plays while its game opens, so "a game is running" turns up in the middle of
   * it. An animation with this set is not finished by that one condition (it still is by Reduce motion,
   * performance mode and a key press), and it starts even if the game is already known to be running.
   */
  duringGame?: boolean
  /**
   * D104: the launch animations and the intro play in performance mode too (shortened by their own code); they are
   * still replaced by their plain version when Reduce motion is on.
   */
  duringPerformance?: boolean
  /**
   * Anime.js replaces an earlier animation of a property on the same element the moment a later one is created, even
   * a delayed one. 'none' keeps both (the later one reads the value as it is when it is created); the default stays
   * 'replace'. Prefer creating a delayed animation when it is due.
   */
  composition?: 'replace' | 'none' | 'blend'
}

type AnimeModule = typeof import('animejs')
type Running = { complete: () => unknown; duringGame?: boolean }

let conditions: MotionConditions = {
  reduceMotion: false,
  performanceMode: false,
  gameRunning: false,
  // D70: Reduce motion is Off by default: Windows' own animation setting is not followed.
  ignoreSystem: true,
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
    // The launch splash goes on through "a game is running" (that alone); everything else finishes now.
    const onlyTheGame = motionAllowed(true)
    for (const animation of [...running])
      if (!(onlyTheGame && animation.duringGame)) animation.complete()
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

/** `ignoreGame`: whether motion is allowed apart from a running game (the launch splash's own question). */
export function motionAllowed(ignoreGame = false, ignorePerformance = false) {
  return !(
    conditions.reduceMotion ||
    (conditions.performanceMode && !ignorePerformance) ||
    (conditions.gameRunning && !ignoreGame) ||
    (!conditions.ignoreSystem && prefersReducedMotion())
  )
}

function length(value: number | string, unit: string) {
  return typeof value === 'number' ? `${value}${unit}` : value
}

/** Writes the final state as inline styles, the same way whichever path got there. */
export function applyFinalState(
  element: HTMLElement | SVGElement,
  final: MotionFinalState,
) {
  if (final.opacity !== undefined) element.style.opacity = String(final.opacity)
  if (final.clipPath !== undefined) element.style.clipPath = final.clipPath
  if (final.filter !== undefined) element.style.filter = final.filter
  if (final.strokeDashoffset !== undefined)
    element.style.strokeDashoffset = String(final.strokeDashoffset)
  const transforms = [
    final.translateX === undefined
      ? null
      : `translateX(${length(final.translateX, 'px')})`,
    final.translateY === undefined
      ? null
      : `translateY(${length(final.translateY, 'px')})`,
    final.scale === undefined ? null : `scale(${final.scale})`,
    final.scaleX === undefined ? null : `scaleX(${final.scaleX})`,
    final.scaleY === undefined ? null : `scaleY(${final.scaleY})`,
    final.rotate === undefined
      ? null
      : `rotate(${length(final.rotate, 'deg')})`,
    final.rotateX === undefined ? null : `rotateX(${final.rotateX}deg)`,
    final.rotateY === undefined ? null : `rotateY(${final.rotateY}deg)`,
  ].filter(Boolean)
  if (transforms.length > 0) element.style.transform = transforms.join(' ')
}

/**
 * Anime.js 4 no longer reads the string "cubicBezier(a, b, c, d)": it warns on every call and falls back to a
 * linear ease, so the Shadow Mode open-game flight and the achievement card were not easing at all. The curve
 * is made with the module's own function, so callers keep writing the string.
 */
function easing(module: AnimeModule, ease: string | undefined) {
  const curve =
    /^cubicBezier\(\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*\)$/.exec(
      ease ?? '',
    )
  if (!curve) return ease ?? 'out(3)'
  const [a, b, c, d] = curve.slice(1).map(Number) as [
    number,
    number,
    number,
    number,
  ]
  return module.cubicBezier(a, b, c, d)
}

/** Starts loading Anime.js now (a screen that is about to animate a lot asks for it early). */
export function preloadMotion() {
  return (anime ??= import('animejs'))
}

/**
 * Animates `element` to `final`, or applies `final` at once when motion is off.
 * Resolves when the element shows its final state.
 */
export async function animateTo(
  element: HTMLElement | SVGElement,
  final: MotionFinalState,
  options: MotionOptions = {},
): Promise<void> {
  if (!motionAllowed(options.duringGame, options.duringPerformance)) {
    applyFinalState(element, final)
    return
  }
  const module = await (anime ??= import('animejs'))
  const { animate } = module
  // Conditions may have changed while the module loaded (a game started, for example).
  if (!motionAllowed(options.duringGame, options.duringPerformance)) {
    applyFinalState(element, final)
    return
  }
  await new Promise<void>((resolve) => {
    let finished = false
    const animation: Running = animate(element, {
      ...final,
      duration: options.duration ?? 180,
      delay: options.delay ?? 0,
      ease: easing(module, options.ease),
      ...(options.composition ? { composition: options.composition } : {}),
      onComplete: () => {
        finished = true
        running.delete(animation)
        resolve()
      },
    })
    animation.duringGame = options.duringGame
    if (!finished) running.add(animation)
  })
  applyFinalState(element, final)
}

/** Starts from `from` and animates to `to`; with motion off, `to` is applied at once. */
export async function animateFromTo(
  element: HTMLElement | SVGElement,
  from: MotionFinalState,
  to: MotionFinalState,
  options: MotionOptions = {},
): Promise<void> {
  if (!motionAllowed(options.duringGame, options.duringPerformance)) {
    applyFinalState(element, to)
    return
  }
  applyFinalState(element, from)
  await animateTo(element, to, options)
}

/**
 * Runs `onUpdate` with a number moving from `from` to `to` (a counter, a circle's radius).
 * With motion off it is called once with `to`. Nothing keeps running after it ends.
 */
export async function animateValue(
  from: number,
  to: number,
  onUpdate: (value: number) => void,
  options: MotionOptions = {},
): Promise<void> {
  if (!motionAllowed()) {
    onUpdate(to)
    return
  }
  const module = await (anime ??= import('animejs'))
  const { animate } = module
  if (!motionAllowed()) {
    onUpdate(to)
    return
  }
  const state = { value: from }
  onUpdate(from)
  await new Promise<void>((resolve) => {
    let finished = false
    const animation: Running = animate(state, {
      value: to,
      duration: options.duration ?? 180,
      delay: options.delay ?? 0,
      ease: easing(module, options.ease),
      onUpdate: () => onUpdate(state.value),
      onComplete: () => {
        finished = true
        running.delete(animation)
        resolve()
      },
    })
    if (!finished) running.add(animation)
  })
  onUpdate(to)
}

/**
 * Runs `work` after `ms`, or at once when motion is off. A single timeout that ends by itself,
 * the way the packs' own scripts sequence a moment's steps.
 */
export function after(ms: number, work: () => void) {
  if (!motionAllowed() || ms <= 0) {
    work()
    return
  }
  setTimeout(() => {
    work()
  }, ms)
}

/**
 * A move or a fade that the graphics card runs on its own (the browser's animation, not Anime.js): it stays even while
 * the page behind it is being built or a trailer plays. The same guard as `animateTo`: null, and nothing moves, when
 * motion is off; one that is running ends at once when it is turned off.
 */
export function playFrames(
  element: Element,
  frames: Keyframe[],
  options: KeyframeAnimationOptions,
): Animation | null {
  if (!motionAllowed() || typeof element.animate !== 'function') return null
  const animation = element.animate(frames, { fill: 'backwards', ...options })
  const entry: Running = { complete: () => animation.finish() }
  running.add(entry)
  const over = () => void running.delete(entry)
  animation.finished.then(over, over)
  return animation
}
