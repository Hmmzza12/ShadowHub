/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { resolve as resolvePath } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * A3: the TV top bar sits on a dark fade over any art, so its tabs, badge and clock stay readable on a
 * white picture. Read from src/index.css, like the other contrast tests.
 */
const css = readFileSync(resolvePath(process.cwd(), 'src/index.css'), 'utf8')

function tokens(selector: string) {
  const start = css.indexOf(`${selector} {`)
  if (start < 0) throw new Error(`Missing ${selector}`)
  const body = css.slice(start, css.indexOf('\n}', start))
  return Object.fromEntries(
    [...body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map((m) => [
      m[1]!,
      m[2]!.trim(),
    ]),
  )
}
const channel = (v: number) => {
  const s = v / 255
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
}
const luminance = ([r, g, b]: number[]) =>
  0.2126 * channel(r!) + 0.7152 * channel(g!) + 0.0722 * channel(b!)
const hex = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16))
const contrast = (a: number[], b: number[]) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi! + 0.05) / (lo! + 0.05)
}

describe('TV top bar over art (A3)', () => {
  const fade = /rgb\((\d+) (\d+) (\d+) \/ (\d+)%\)/.exec(
    tokens(':root')['--sh-top-fade']!,
  )
  const alpha = Number(fade![4]) / 100
  // The fade's strongest colour over a pure white picture.
  const overWhite = [Number(fade![1]), Number(fade![2]), Number(fade![3])].map(
    (c) => c * alpha + 255 * (1 - alpha),
  )
  it.each([
    [':root', 'Obsidian'],
    [
      ":root[data-theme='aurora']",
      'Aurora Graphite (and the dark islands of Silver)',
    ],
    [":root[data-theme='studio']", 'Studio'],
  ])('keeps the tabs and clock readable over white art in %s', (selector) => {
    const t = tokens(selector)
    for (const name of ['--sh-foreground', '--sh-text-2'])
      expect(contrast(hex(t[name]!), overWhite)).toBeGreaterThanOrEqual(4.5)
  })
})
