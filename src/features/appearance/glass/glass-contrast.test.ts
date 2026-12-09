/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { resolve as resolvePath } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  ART_HEIGHT,
  ART_WIDTH,
  blurPixels,
  brightness,
  veilFor,
  type GlassStrength,
  type Pixels,
} from './glass-model'

/**
 * D65: Glass's text is white over frosted panels over blurred art, so its contrast depends on the art.
 * This reads the real tokens from glass.css and composites them over the art of a white fixture and of
 * noisy fixtures, after the same blur and the same veil the app uses. Text 4.5:1, the rest of the
 * interface 3:1, on every panel and on the bare backdrop.
 */
const stylesheet = readFileSync(
  resolvePath(process.cwd(), 'src/features/appearance/glass/glass.css'),
  'utf8',
).replace(/\/\*[\s\S]*?\*\//g, '')

function block(selector: string): Record<string, string> {
  const start = stylesheet.indexOf(`${selector} {`)
  if (start < 0) throw new Error(`Missing ${selector} block in glass.css`)
  const body = stylesheet.slice(start, stylesheet.indexOf('}', start))
  const tokens: Record<string, string> = {}
  for (const match of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g))
    tokens[match[1]!] = match[2]!.trim()
  return tokens
}

type Rgb = [number, number, number]
type Rgba = [number, number, number, number]

function color(value: string): Rgba {
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(value)
  if (short)
    return [
      parseInt(short[1]! + short[1]!, 16),
      parseInt(short[2]! + short[2]!, 16),
      parseInt(short[3]! + short[3]!, 16),
      1,
    ]
  const hex = /^#([0-9a-f]{6})$/i.exec(value)
  if (hex) {
    const n = parseInt(hex[1]!, 16)
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255, 1]
  }
  const rgb = /^rgb\((\d+) (\d+) (\d+)(?: \/ (\d+)%)?\)$/.exec(value)
  if (rgb)
    return [
      Number(rgb[1]),
      Number(rgb[2]),
      Number(rgb[3]),
      rgb[4] === undefined ? 1 : Number(rgb[4]) / 100,
    ]
  throw new Error(`Unsupported colour ${value}`)
}

function over(top: Rgba, bottom: Rgb): Rgb {
  const a = top[3]
  return [0, 1, 2].map((i) => top[i]! * a + bottom[i]! * (1 - a)) as Rgb
}

function luminance([r, g, b]: Rgb) {
  const lin = (c: number) => {
    const v = c / 255
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
}

function contrast(a: Rgb, b: Rgb) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi! + 0.05) / (lo! + 0.05)
}

// A deterministic noisy picture: every channel of every pixel random.
function noisy(seed: number, floor = 0): Pixels {
  let state = seed
  const next = () => {
    state = (state * 1664525 + 1013904223) >>> 0
    return state / 2 ** 32
  }
  const data = new Uint8ClampedArray(ART_WIDTH * ART_HEIGHT * 4)
  for (let i = 0; i < data.length; i += 4) {
    data[i] = floor + next() * (255 - floor)
    data[i + 1] = floor + next() * (255 - floor)
    data[i + 2] = floor + next() * (255 - floor)
    data[i + 3] = 255
  }
  return { data, width: ART_WIDTH, height: ART_HEIGHT }
}
function white(): Pixels {
  const data = new Uint8ClampedArray(ART_WIDTH * ART_HEIGHT * 4).fill(255)
  return { data, width: ART_WIDTH, height: ART_HEIGHT }
}

/** The brightest pixel of a blurred picture, under the veil the app would put on it. */
function veiledBrightest(source: Pixels, strength: GlassStrength): Rgb {
  const blurred = blurPixels(source)
  const veil = veilFor(strength, brightness(blurred))
  let best: Rgb = [0, 0, 0]
  for (let i = 0; i < blurred.data.length; i += 4) {
    const px: Rgb = [
      blurred.data[i]!,
      blurred.data[i + 1]!,
      blurred.data[i + 2]!,
    ]
    if (luminance(px) > luminance(best)) best = px
  }
  return over([0, 0, 0, veil], best)
}

const base = block(":root[data-theme='glass']")
const strongTokens = {
  ...base,
  ...block(":root[data-theme='glass'][data-glass-strength='strong']"),
}
const solid = {
  ...base,
  ...block(":root[data-theme='glass'][data-glass='solid']"),
}

const FIXTURES: [string, Pixels][] = [
  ['a white picture', white()],
  ['a noisy picture', noisy(7)],
  ['a bright noisy picture', noisy(11, 128)],
]
const MODES: [string, Record<string, string>, GlassStrength][] = [
  ['calm', base, 'calm'],
  ['strong', strongTokens, 'strong'],
]

describe.each(MODES)('Glass, %s, over the art', (_label, tokens, strength) => {
  const c = (name: string) => color(tokens[name]!)
  describe.each(FIXTURES)('on %s', (_name, picture) => {
    const backdrop = veiledBrightest(picture, strength)
    const raise = over(c('--sh-raise'), backdrop)
    const sunk = over(c('--sh-sunk'), backdrop)
    const chips = over(c('--sh-raise-2'), raise)
    // D72: the strong panel of everything that floats, over the same worst-case backdrop.
    const floating = over(c('--glass-floating'), backdrop)
    const panels: [string, Rgb][] = [
      ['the backdrop', backdrop],
      ['a panel', raise],
      ['a floating panel', floating],
      ['the sidebar', sunk],
      ['a chip', chips],
    ]

    it.each(panels)('white text is at least 4.5:1 on %s', (_p, surface) => {
      expect(
        contrast(over(c('--sh-foreground'), surface), surface),
      ).toBeGreaterThanOrEqual(4.5)
    })
    it.each(panels)(
      'secondary text (78 % white) is at least 4.5:1 on %s',
      (_p, surface) => {
        expect(
          contrast(over(c('--sh-text-2'), surface), surface),
        ).toBeGreaterThanOrEqual(4.5)
      },
    )
    it.each(panels)('tertiary text is at least 4.5:1 on %s', (_p, surface) => {
      expect(
        contrast(over(c('--sh-text-3'), surface), surface),
      ).toBeGreaterThanOrEqual(4.5)
    })
    it.each(panels)(
      'the white focus ring is at least 3:1 on %s',
      (_p, surface) => {
        expect(
          contrast(over(c('--sh-accent'), surface), surface),
        ).toBeGreaterThanOrEqual(3)
      },
    )
    it.each(['--sh-saves', '--sh-problems', '--sh-warning'])(
      '%s is at least 4.5:1 on a panel',
      (token) => {
        expect(contrast(over(c(token), raise), raise)).toBeGreaterThanOrEqual(
          4.5,
        )
      },
    )
  })

  it('keeps dark text on the white primary button readable, at rest and on hover', () => {
    for (const fill of ['--sh-accent', '--sh-accent-hover'])
      expect(
        contrast(
          over(c('--sh-accent-foreground'), [255, 255, 255]),
          over(c(fill), [0, 0, 0]),
        ),
      ).toBeGreaterThanOrEqual(4.5)
  })
})

describe('Glass on solid panels (performance mode, a running game, software rendering, Windows 10)', () => {
  const c = (name: string) => color(solid[name]!)
  const slate = c('--sh-background').slice(0, 3) as Rgb
  const surfaces: [string, Rgb][] = [
    ['the slate backdrop', slate],
    ['a panel', over(c('--sh-raise'), slate)],
    ['the sidebar', over(c('--sh-sunk'), slate)],
    ['a chip', over(c('--sh-raise-2'), over(c('--sh-raise'), slate))],
  ]
  it.each(surfaces)('all text is at least 4.5:1 on %s', (_n, surface) => {
    for (const token of [
      '--sh-foreground',
      '--sh-text-2',
      '--sh-text-3',
      '--sh-saves',
      '--sh-problems',
      '--sh-warning',
    ])
      expect(
        contrast(over(c(token), surface), surface),
        token,
      ).toBeGreaterThanOrEqual(4.5)
    expect(
      contrast(over(c('--sh-accent'), surface), surface),
    ).toBeGreaterThanOrEqual(3)
  })
  it('has no live blur on the floating parts', () => {
    expect(solid['--glass-live-blur']).toBe('none')
  })
})

describe('Glass with no art', () => {
  it('uses a deep slate backdrop, never a flat black', () => {
    const slate = color(base['--sh-background']!).slice(0, 3) as Rgb
    expect(slate).not.toEqual([0, 0, 0])
    expect(luminance(slate)).toBeLessThan(0.02)
  })
})
