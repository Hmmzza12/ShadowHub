import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Every bundled glyph stays readable on both themes' hint bars: a symbol on its dark button
 * contrasts at least 4.5:1, and the button's edge (or a light icon) at least 3:1 against the bar.
 */
const root = join(process.cwd(), 'src/assets/pad-glyphs')
const css = readFileSync(join(process.cwd(), 'src/index.css'), 'utf8')

function token(block: string, name: string) {
  const match = new RegExp(`${name}:[ \\t]*(#[0-9a-fA-F]{6})`).exec(block)
  if (!match) throw new Error(`missing ${name}`)
  return match[1]!
}
const obsidian = css.slice(css.indexOf(':root {'))
const aurora = css.slice(css.indexOf(":root[data-theme='aurora']"))
function rgb(hex: string) {
  return [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255)
}
function luminance(hex: string) {
  const [r, g, b] = rgb(hex).map((c) =>
    c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4,
  )
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
}
function contrast(a: string, b: string) {
  const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m)
  return (x! + 0.05) / (y! + 0.05)
}
function mix(a: string, b: string, weight: number) {
  const [p, q] = [rgb(a), rgb(b)]
  return (
    '#' +
    p
      .map((c, i) =>
        Math.round((c * weight + q[i]! * (1 - weight)) * 255)
          .toString(16)
          .padStart(2, '0'),
      )
      .join('')
  )
}

// Obsidian's bar sits on the background; Aurora's pill is the raise colour at 80 % over it.
const bars = {
  obsidian: token(obsidian, '--sh-background'),
  aurora: mix(
    token(aurora, '--sh-raise'),
    token(aurora, '--sh-background'),
    0.8,
  ),
  // Aurora Silver (D61) is light: each glyph sits on a small dark chip there (aurora-silver.css).
  silver: '#1d1d1f',
}

// One folder per device family; the licence file sits beside them.
const models = readdirSync(root, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
const glyphs = models.flatMap((model) =>
  readdirSync(join(root, model)).map((file) => ({
    name: `${model}/${file}`,
    svg: readFileSync(join(root, model, file), 'utf8'),
  })),
)

describe('controller glyphs', () => {
  it('bundles 12 glyphs for each of DualSense, DualShock 4 and Xbox, credited to Kenney', () => {
    expect(glyphs).toHaveLength(36)
    for (const glyph of glyphs)
      expect(glyph.svg).toContain('Kenney Input Prompts')
    // No console logos: the PS button and the Xbox Guide button are never bundled.
    expect(
      glyphs.some((glyph) => /guide|ps_button|home/i.test(glyph.name)),
    ).toBe(false)
  })

  it.each(glyphs)('$name reads clearly on both hint bars', ({ svg }) => {
    const fills = [...svg.matchAll(/fill="(#[0-9A-Fa-f]{6})"/g)].map(
      (m) => m[1]!,
    )
    const edge = /stroke="(#[0-9A-Fa-f]{6})"/.exec(svg)?.[1]
    if (edge) {
      const [body, symbol] = fills
      expect(contrast(symbol!, body!)).toBeGreaterThanOrEqual(4.5)
      for (const bar of Object.values(bars))
        expect(contrast(edge, bar)).toBeGreaterThanOrEqual(3)
    } else {
      for (const fill of fills)
        for (const bar of Object.values(bars))
          expect(contrast(fill, bar)).toBeGreaterThanOrEqual(4.5)
    }
  })
})
