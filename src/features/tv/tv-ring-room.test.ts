/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { resolve as resolvePath } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * A focused tile, button or row draws a 6 px ring (3 px gap, 3 px accent). Every TV container that
 * scrolls or clips its children must leave that much room, or the ring is cut at the edge. The browser
 * scrolls a focused tile flush to the edge of its container, so scroll containers also carry
 * scroll-padding. The real check (focus each element, measure the ring against every clipping
 * ancestor) is run on the built app; this keeps the rules from being undone.
 */
const read = (name: string) =>
  readFileSync(resolvePath(process.cwd(), `src/features/tv/${name}`), 'utf8')

function rule(css: string, selector: string) {
  const start = css.indexOf(`\n${selector} {`)
  if (start < 0) throw new Error(`Missing ${selector}`)
  return css.slice(start, css.indexOf('\n}', start))
}
const px = (value: string | undefined) => Number(value?.replace('px', ''))
/** The largest of the numbers in a padding / margin shorthand. */
const widest = (text: string | undefined) =>
  Math.max(
    ...(text ?? '')
      .split(/\s+/)
      .map((part) => (part.endsWith('px') ? Math.abs(px(part)) : 0)),
  )
const declared = (body: string, property: string) =>
  new RegExp(`\\n\\s*${property}:\\s*([^;]+);`).exec(body)?.[1]

const SCROLLERS: [string, string][] = [
  ['tv.css', '.tv-row__items'],
  ['tv.css', '.tv-library__scroller'],
  ['tv.css', '.tv-wall__grid'],
  ['tv.css', '.tv-saves__games'],
  ['tv.css', '.tv-saves__detail'],
  ['tv.css', '.tv-saves__timeline'],
  ['tv.css', '.tv-inspector__rows'],
  ['tv-store.css', '.tv-store__grid'],
  ['tv-store-studio.css', '.tv-sstore__list'],
  ['tv-achievements.css', '.tv-ach'],
  ['tv-settings.css', '.tv-set__panel'],
  ['tv-settings.css', '.tv-set__group'],
]

describe('TV rows and lists leave room for the focus ring', () => {
  it.each(SCROLLERS)('%s %s has 10 px or more of padding', (file, selector) => {
    const body = rule(read(file), selector)
    expect(widest(declared(body, 'padding'))).toBeGreaterThanOrEqual(10)
  })

  it.each(
    SCROLLERS.filter(([, selector]) => selector !== '.tv-set__group').filter(
      ([, selector]) => selector !== '.tv-saves__timeline',
    ),
  )(
    '%s %s scrolls with scroll-padding, so a focused tile is not flush with the edge',
    (file, selector) => {
      const body = rule(read(file), selector)
      expect(widest(declared(body, 'scroll-padding'))).toBeGreaterThanOrEqual(
        selector === '.tv-library__scroller' || selector === '.tv-ach' ? 0 : 10,
      )
    },
  )

  it('hero blocks clip their text, not the ring of the buttons in them', () => {
    const css = read('tv.css')
    // Home (Spotlight, Rows) and the details hero all use clip with a 12 px margin.
    expect(
      css.match(/overflow: clip;\n {2}overflow-clip-margin: 12px;/g),
    ).toHaveLength(2)
    expect(css).not.toMatch(/\.tv-details__hero \{[^}]*overflow: hidden/)
  })

  it('a settings note sits more than the ring away from the group beside it', () => {
    const css = read('tv-settings.css')
    expect(
      px(declared(rule(css, '.tv-set__pad-note'), 'margin')?.split(' ')[0]),
    ).toBeGreaterThan(6)
    expect(css).toContain('.tv-set__group + .tv-set__pad-note')
  })
})
