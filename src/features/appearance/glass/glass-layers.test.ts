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
