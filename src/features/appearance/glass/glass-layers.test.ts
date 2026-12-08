import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'

/**
 * Found on the built exe: Glass's backdrop is a positioned layer at the back of the shell, and the title
 * bar (not positioned) was painted under it, leaving a blank bar. The title bar must be its own layer.
 */
it('keeps the title bar above the Glass backdrop', () => {
  const css = readFileSync(join(__dirname, 'glass.css'), 'utf8')
  const rule = /:root\[data-theme='glass'\] \.sh-titlebar \{([^}]*)\}/.exec(css)
  expect(rule?.[1]).toMatch(/position:\s*relative/)
  expect(rule?.[1]).toMatch(/z-index:\s*1/)
})

/**
 * Found on the built exe: Glass's white focus ring was drawn around the whole Shadow Mode tile (art, title
 * and time played) as well as around the art, because its rule is stronger than the one that keeps a tile's
 * ring on the art. The tiles must keep the art-only ring in Glass.
 */
it('keeps the art-only ring of Shadow Mode tiles in Glass', () => {
  const css = readFileSync(join(__dirname, 'glass.css'), 'utf8')
  for (const tile of ['tv-cover', 'tv-landscape'])
    for (const state of ['focus', 'focus-visible'])
      expect(css).toContain(
        `:root[data-theme='glass'] .tv-shell .${tile}:${state}`,
      )
  const rule = /\.tv-landscape:focus-visible \{([^}]*)\}/.exec(css)
  expect(rule?.[1]).toMatch(/box-shadow:\s*none/)
})
