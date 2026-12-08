import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'

/**
 * Found on the built exe: in the beta a game with "Local only" saves says nothing, but its chip was still
 * drawn as a blank pill on the game page and on Shadow Mode's Home. Empty chips are hidden.
 */
it.each([
  ['details/details.css', '.sh-pill-chip'],
  ['tv/tv.css', '.tv-chip'],
])('hides an empty chip in %s', (file, selector) => {
  const css = readFileSync(join(__dirname, '..', file), 'utf8')
  expect(css).toContain(`${selector}:empty {\n  display: none;\n}`)
})
