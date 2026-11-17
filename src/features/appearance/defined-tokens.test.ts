import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { expect, it } from 'vitest'

/**
 * A `var(--name)` with no definition anywhere silently paints nothing: the achievement bar
 * once had no fill and its focus ring was invisible because `--color-primary` never existed.
 * Every custom property a stylesheet reads must be set in a stylesheet or by the app's code.
 */
const SRC = resolve(__dirname, '../..')

function files(folder: string, ends: string[]): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name)
    if (entry.isDirectory()) return files(path, ends)
    return ends.some((end) => entry.name.endsWith(end)) ? [path] : []
  })
}

it('reads only custom properties that something defines', () => {
  const css = files(SRC, ['.css']).map((file) => ({
    file,
    text: readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, ''),
  }))
  const code = files(SRC, ['.ts', '.tsx'])
    .filter((file) => !/\.test\.tsx?$/.test(file))
    .map((file) => readFileSync(file, 'utf8'))
    .join('\n')
  const defined = new Set<string>()
  for (const { text } of css)
    for (const match of text.matchAll(/(--[\w-]+)\s*:/g)) defined.add(match[1]!)
  for (const match of code.matchAll(/['"`](--[\w-]+)['"`]/g))
    defined.add(match[1]!)
  const missing: string[] = []
  for (const { file, text } of css)
    for (const match of text.matchAll(/var\(\s*(--[\w-]+)\s*(,)?/g))
      // A var() with a fallback is fine without a definition.
      if (!defined.has(match[1]!) && !match[2])
        missing.push(`${relative(SRC, file).replace(/\\/g, '/')}: ${match[1]}`)
  expect([...new Set(missing)].sort()).toEqual([])
})
