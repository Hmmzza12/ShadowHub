import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { expect, it } from 'vitest'

/**
 * Idle CPU (ui-direction §9): an animation that never ends keeps the page drawing frames even
 * when nothing happens, hidden or not. Each one here must only run while its element is busy
 * or loading. A new endless animation shows up in this list and needs the same care.
 */
const SRC = resolve(__dirname, '../..')

function stylesheets(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name)
    if (entry.isDirectory()) return stylesheets(path)
    return entry.name.endsWith('.css') ? [path] : []
  })
}

function rules() {
  return stylesheets(SRC).flatMap((file) => {
    const css = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((match) => ({
      file: relative(SRC, file).replace(/\\/g, '/'),
      selector: match[1]!.trim(),
      body: match[2]!,
    }))
  })
}

it('runs endless animations only on busy or loading elements', () => {
  const endless = rules()
    .filter((rule) => /animation:[^;]*infinite/.test(rule.body))
    .map((rule) => `${rule.file}: ${rule.selector}`)
    .sort()
  expect(endless).toEqual(
    [
      // Skeletons exist only while their data loads.
      'components/library/library.css: .sh-skeleton__art,\n.sh-skeleton__line',
      // The spinner: paused below unless its button is busy.
      'components/feedback/feedback.css: .sh-spinner',
      'features/details/details.css: .sh-hero--loading',
      'features/settings/saves-pages.css: .sh-sum--loading',
    ].sort(),
  )
  // A button always lays out its hidden busy label: its spinner must not turn while idle.
  expect(
    rules().some(
      (rule) =>
        rule.selector.includes(".sh-btn:not([aria-busy='true']) .sh-spinner") &&
        /animation:\s*none/.test(rule.body),
    ),
  ).toBe(true)
})
