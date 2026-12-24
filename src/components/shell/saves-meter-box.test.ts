import { globSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { readCss, rulesOf } from '@/test/css-rules'

/** The box's own class, not its parts (`sh-saves-meter__bar`). */
const BOX = /\.sh-saves-meter(?![\w-])/
const files = globSync('src/**/*.css').map((file) => file.replace(/\\/g, '/'))
const rules = files.flatMap((file) =>
  rulesOf(readCss(file))
    .filter((rule) => rule.selectors.some((selector) => BOX.test(selector)))
    .map((rule) => ({ file, ...rule })),
)

describe('the "Saves protected" box in the sidebar', () => {
  it('has its class name to itself, so the styles of another page cannot squash it', () => {
    expect(files.length).toBeGreaterThan(10)
    expect(
      rules
        .filter((rule) => rule.file !== 'src/components/shell/shell.css')
        // A theme may colour it, and says so in its selector.
        .filter((rule) =>
          rule.selectors.some((s) => !s.startsWith(':root[data-theme=')),
        ),
    ).toEqual([])
  })

  it('is as high as its words: no fixed height, nothing cut off, never made smaller by the list above', () => {
    for (const rule of rules)
      expect(rule.body).not.toMatch(/(^|[\s;])(max-)?height:|overflow/)
    expect(
      rules.find((rule) => rule.selectors.includes('.sh-saves-meter'))?.body,
    ).toContain('flex: none')
    const list = rulesOf(readCss('src/components/shell/shell.css'))
      .filter((rule) => rule.selectors.includes('.sh-sidebar__scroll'))
      .map((rule) => rule.body)
      .join(';')
    expect(list).toMatch(/overflow-y: auto/)
    expect(list).toMatch(/min-height: 0/)
  })
})
