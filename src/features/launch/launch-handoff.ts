import { fromTo } from './launch-kit'

/**
 * The hand-off from a launch animation to the app (design: "Hex Fold → Star Bloom" and "Star Warp"). While a launch
 * animation plays, the app (`#root`: Home, the library, or Shadow Mode's Home) is mounted and laid out behind it at
 * opacity 0, with its first covers already decoded, so nothing heavy runs during the fly-through and the bloom. At
 * the bloom the app fades in from 1.03 to 1 over 400 ms while its title, toolbar and first row slide up 16 px, one
 * after the other. Only transform and opacity move.
 */
const root = () => document.getElementById('root')

/** The app waits, hidden, behind the animation. */
export function hideHome() {
  const element = root()
  if (!element) return
  // Not quite 0: a page at exactly 0 is not painted at all, and the first frame of the fade-in would have to draw the
  // whole app at once (a hitch in the bloom). At 0.1 % it is painted behind the animation, invisible, and ready.
  element.style.opacity = '0.001'
  element.style.willChange = 'opacity, transform'
}

/** The app is back as it was (a launch animation that ended any other way, or was skipped). */
export function showHome() {
  const element = root()
  if (!element) return
  element.style.opacity = ''
  element.style.transform = ''
  element.style.willChange = ''
}

/** The bloom hands the screen over: the app fades in and scales into place, its first things sliding up. */
export function revealHome() {
  const element = root()
  if (!element) return Promise.resolve()
  const region = document.querySelector('.sh-shell__main, .tv-main')
  const things = [...(region?.firstElementChild?.children ?? [])]
    .slice(0, 4)
    .filter((one): one is HTMLElement => one instanceof HTMLElement)
  things.forEach((thing, index) => {
    void fromTo(
      thing,
      { opacity: 0, translateY: 16 },
      { opacity: 1, translateY: 0 },
      { duration: 380, delay: 60 + index * 70, ease: 'outCubic' },
    ).then(() => {
      thing.style.opacity = ''
      thing.style.transform = ''
    })
  })
  return fromTo(
    element,
    { opacity: 0.001, scale: 1.03 },
    { opacity: 1, scale: 1 },
    { duration: 400, ease: 'outCubic' },
  ).then(showHome)
}
