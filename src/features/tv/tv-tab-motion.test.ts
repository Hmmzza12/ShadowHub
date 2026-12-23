import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setMotionConditions } from '@/features/motion/motion'
import { playTab, readTab } from './tv-tab-motion'

interface Played {
  element: Element
  frames: Keyframe[]
  options: KeyframeAnimationOptions
  cancelled: boolean
  end: () => void
}
let played: Played[] = []

/** jsdom has neither layout nor animations: both are said here. */
function page() {
  document.body.innerHTML = `<section class="tv-details"><div class="tv-details__hero"><h1 class="tv-hero-title">Name</h1><p class="tv-details__summary">Text</p></div><div class="tv-details__tabs"><button class="tv-details__tab" aria-selected="true">Overview</button></div><div class="tv-details__panel">Panel</div></section>`
  return document.querySelector<HTMLElement>('.tv-details')!
}
const put = (selector: string, y: number, height = 40) =>
  vi
    .spyOn(document.querySelector(selector)!, 'getBoundingClientRect')
    .mockReturnValue(new DOMRect(50, y, height ? 300 : 0, height))
const of = (selector: string) =>
  played.filter((one) => one.element.matches(selector) && !one.cancelled)

beforeEach(() => {
  played = []
  setMotionConditions({ reduceMotion: false, ignoreSystem: true })
  if (!('DOMRect' in globalThis))
    vi.stubGlobal(
      'DOMRect',
      class {
        left: number
        top: number
        constructor(
          public x: number,
          public y: number,
          public width: number,
          public height: number,
        ) {
          this.left = x
          this.top = y
        }
      },
    )
  Element.prototype.animate = function (
    this: Element,
    frames: Keyframe[],
    options: KeyframeAnimationOptions,
  ) {
    let end = () => {}
    let drop = () => {}
    const finished = new Promise<void>((resolve, reject) => {
      end = resolve
      drop = () => reject(new Error('cancelled'))
    })
    finished.catch(() => undefined)
    const one: Played = {
      element: this,
      frames,
      options,
      cancelled: false,
      end,
    }
    played.push(one)
    return {
      finished,
      finish: end,
      cancel: () => {
        one.cancelled = true
        drop()
      },
    }
  } as never
})
afterEach(() => {
  delete (Element.prototype as Partial<Element>).animate
  setMotionConditions({ reduceMotion: false, ignoreSystem: false })
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

describe('changing tab on a game’s page', () => {
  it('brings the content in from the side you go to, 40 px and 200 ms', () => {
    const root = page()
    playTab(root, readTab(root), 1)
    const [panel] = of('.tv-details__panel')
    expect(panel!.frames[0]).toMatchObject({
      opacity: 0,
      transform: 'translate(40px, 0px)',
    })
    expect(panel!.options.duration).toBe(200)
    playTab(root, readTab(root), -1)
    expect(of('.tv-details__panel')[0]!.frames[0]).toMatchObject({
      transform: 'translate(-40px, 0px)',
    })
  })

  it('moves the title and the tabs from where they were, and lets what the tab hides fade', () => {
    const root = page()
    put('.tv-hero-title', 300)
    put('.tv-details__summary', 360)
    put('.tv-details__tabs', 500)
    const was = readTab(root)
    put('.tv-hero-title', 60)
    put('.tv-details__summary', 0, 0)
    put('.tv-details__tabs', 160)
    playTab(root, was, 1)
    expect(of('.tv-hero-title')[0]!.frames[0]!.transform).toBe(
      'translate(0px, 240px) scale(1)',
    )
    expect(of('.tv-details__tabs')[0]!.frames[0]!.transform).toBe(
      'translate(0px, 340px) scale(1)',
    )
    // The content travels with the tabs above it.
    expect(of('.tv-details__panel')[0]!.frames[0]!.transform).toBe(
      'translate(40px, 340px)',
    )
    // The summary has no place now: a copy of it fades where it was.
    const [ghost] = of('.tv-details__summary')
    expect(ghost!.element).toHaveAttribute('aria-hidden', 'true')
    expect(ghost!.frames.at(-1)).toMatchObject({ opacity: 0 })
  })

  it('never queues: a quick second press ends the first change at once', () => {
    const root = page()
    playTab(root, readTab(root), 1)
    const first = [...played]
    playTab(root, readTab(root), 1)
    playTab(root, readTab(root), -1)
    expect(first.every((one) => one.cancelled)).toBe(true)
    expect(of('.tv-details__panel')).toHaveLength(1)
    // Nothing covers the page and nothing waits before the content comes.
    expect(of('.tv-details__panel')[0]!.options.delay ?? 0).toBe(0)
  })

  it('only moves and fades', () => {
    const root = page()
    put('.tv-hero-title', 300)
    const was = readTab(root)
    put('.tv-hero-title', 60)
    playTab(root, was, 1)
    const names = new Set(
      played.flatMap((one) => one.frames.flatMap((f) => Object.keys(f))),
    )
    for (const name of names)
      expect(['opacity', 'transform', 'transformOrigin']).toContain(name)
  })

  it('changes at once with Reduce motion', () => {
    setMotionConditions({ reduceMotion: true })
    const root = page()
    playTab(root, readTab(root), 1)
    expect(played).toHaveLength(0)
  })
})
