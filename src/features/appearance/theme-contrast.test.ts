/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { resolve as resolvePath } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * WCAG 2.2 contrast for the launch themes (D43), read straight from src/index.css so the
 * stylesheet stays the only source of the token values. (Vitest returns CSS imports as
 * empty strings, so the file is read from disk.)
 */
const stylesheet = readFileSync(
  resolvePath(process.cwd(), 'src/index.css'),
  'utf8',
)

const PALETTE = [
  '--sh-background',
  '--sh-sunk',
  '--sh-raise',
  '--sh-foreground',
  '--sh-text-2',
  '--sh-text-3',
  '--sh-line',
  '--sh-line-2',
  '--sh-accent',
  '--sh-accent-hover',
  '--sh-accent-foreground',
  '--sh-saves',
  '--sh-problems',
  '--sh-warning',
  '--sh-on-problems',
  '--sh-warning-surface',
  '--sh-warning-border',
  '--sh-problems-surface',
  '--sh-problems-border',
  '--sh-art-scrim',
  '--sh-radius-chip',
  '--sh-radius-card',
  '--sh-radius-dialog',
  '--sh-radius-tile',
] as const

/** Every colour used for text, including the older names screens still use. */
const TEXT = [
  '--sh-foreground',
  '--sh-card-foreground',
  '--sh-text-2',
  '--sh-muted-foreground',
  '--sh-text-3',
  '--sh-accent',
  '--sh-saves',
  '--sh-success',
  '--sh-problems',
  '--sh-danger',
  '--sh-warning',
]

/** Every surface text sits on. */
const SURFACES = [
  '--sh-background',
  '--sh-sunk',
  '--sh-raise',
  '--sh-card',
  '--sh-surface',
  '--sh-muted',
]

/** Text allowed over game art; it always sits on the dark art scrim. */
const ON_ART = ['--sh-foreground', '--sh-text-2']

type Rgba = [number, number, number, number]

function block(selector: string): Record<string, string> {
  const start = stylesheet.indexOf(`${selector} {`)
  if (start < 0) throw new Error(`Missing ${selector} block in index.css`)
  const body = stylesheet.slice(start, stylesheet.indexOf('}', start))
  const tokens: Record<string, string> = {}
  for (const match of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
    tokens[match[1]!] = match[2]!.trim()
  }
  return tokens
}

const obsidian = block(':root')
const aurora = { ...obsidian, ...block(":root[data-theme='aurora']") }
const themes = { obsidian, aurora }

function resolve(tokens: Record<string, string>, name: string): string {
  const value = tokens[name]
  if (value === undefined) throw new Error(`Token ${name} is not defined`)
  const reference = /^var\((--[\w-]+)\)$/.exec(value)
  return reference ? resolve(tokens, reference[1]!) : value
}

function color(value: string): Rgba {
  const hex = /^#([0-9a-f]{6})$/i.exec(value)
  if (hex) {
    const n = Number.parseInt(hex[1]!, 16)
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255, 1]
  }
  const rgb = /^rgb\((\d+) (\d+) (\d+)(?: \/ (\d+)%)?\)$/.exec(value)
  if (rgb) {
    return [
      Number(rgb[1]),
      Number(rgb[2]),
      Number(rgb[3]),
      rgb[4] === undefined ? 1 : Number(rgb[4]) / 100,
    ]
  }
  throw new Error(`Unsupported colour ${value}`)
}

function over(top: Rgba, bottom: Rgba): Rgba {
  const a = top[3]
  return [
    top[0] * a + bottom[0] * (1 - a),
    top[1] * a + bottom[1] * (1 - a),
    top[2] * a + bottom[2] * (1 - a),
    1,
  ]
}

function luminance([r, g, b]: Rgba) {
  const linear = (channel: number) => {
    const c = channel / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b)
}

function contrast(a: Rgba, b: Rgba) {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (high! + 0.05) / (low! + 0.05)
}

describe.each(Object.entries(themes))('%s theme', (_name, tokens) => {
  const c = (name: string) => color(resolve(tokens, name))

  it.each(TEXT.flatMap((text) => SURFACES.map((surface) => [text, surface])))(
    '%s on %s is at least 4.5:1',
    (text, surface) => {
      expect(contrast(c(text!), c(surface!))).toBeGreaterThanOrEqual(4.5)
    },
  )

  it('keeps text on the accent readable, at rest and on hover', () => {
    const onAccent = c('--sh-accent-foreground')
    expect(contrast(onAccent, c('--sh-accent'))).toBeGreaterThanOrEqual(4.5)
    expect(contrast(onAccent, c('--sh-accent-hover'))).toBeGreaterThanOrEqual(
      4.5,
    )
  })

  it('keeps text on the problems colour readable (danger buttons)', () => {
    expect(
      contrast(c('--sh-on-problems'), c('--sh-problems')),
    ).toBeGreaterThanOrEqual(4.5)
  })

  it.each([
    ['--sh-warning-surface', '--sh-warning'],
    ['--sh-problems-surface', '--sh-problems'],
  ])('keeps banner text readable on %s and its dot visible', (surface, dot) => {
    for (const text of ['--sh-foreground', '--sh-text-2']) {
      expect(contrast(c(text), c(surface!)), text).toBeGreaterThanOrEqual(4.5)
    }
    expect(contrast(c(dot!), c(surface!))).toBeGreaterThanOrEqual(3)
  })

  it.each(SURFACES)('shows the focus ring at least 3:1 on %s', (surface) => {
    expect(contrast(c('--sh-ring'), c(surface))).toBeGreaterThanOrEqual(3)
  })

  it.each(ON_ART)(
    'keeps %s readable over a white image under the art scrim',
    (text) => {
      const scrimOverWhite = over(c('--sh-art-scrim'), [255, 255, 255, 1])
      expect(contrast(c(text), scrimOverWhite)).toBeGreaterThanOrEqual(4.5)
    },
  )
})

describe('launch theme tokens', () => {
  it('lets Aurora override every palette token, so nothing leaks from Obsidian', () => {
    const own = block(":root[data-theme='aurora']")
    expect(PALETTE.filter((name) => !(name in own))).toEqual([])
  })

  it('matches DesignSystem.html for both themes', () => {
    const board = {
      obsidian: [
        '#07080a',
        '#101114',
        '#040405',
        '#f3f1ec',
        '#a9a7a2',
        '#8a8883',
        '#c6ff3d',
        '#07080a',
        '#9fe8ff',
        '#ff6b4a',
        '#1b1c21',
        '#2a2c33',
        '12px',
      ],
      aurora: [
        '#120f1c',
        '#1c1729',
        '#0c0a13',
        '#f5eef9',
        '#c4b8d4',
        '#a597b8',
        '#dcc2ff',
        '#120f1c',
        '#86efac',
        '#ff8f7a',
        '#261f36',
        '#3a3254',
        '18px',
      ],
    }
    for (const [name, tokens] of Object.entries(themes)) {
      expect(
        [
          '--sh-background',
          '--sh-raise',
          '--sh-sunk',
          '--sh-foreground',
          '--sh-text-2',
          '--sh-text-3',
          '--sh-accent',
          '--sh-accent-foreground',
          '--sh-saves',
          '--sh-problems',
          '--sh-line',
          '--sh-line-2',
          '--sh-radius-card',
        ].map((token) => resolve(tokens, token)),
      ).toEqual(board[name as keyof typeof board])
    }
  })
})

describe('type and spacing tokens', () => {
  const px = (name: string) => {
    const value = resolve(obsidian, name)
    expect(value, name).toMatch(/^\d+px$/)
    return Number.parseInt(value, 10)
  }
  const sizes = (prefix: string) =>
    Object.keys(obsidian)
      .filter((name) => name.startsWith(prefix))
      .map((name) => [name, px(name)] as const)

  it('matches the DesignSystem.html type ramp', () => {
    expect(sizes('--sh-size-').map(([, size]) => size)).toEqual([
      11, 12, 13, 14, 15, 18, 22, 24,
    ])
    expect(sizes('--sh-tv-size-').map(([, size]) => size)).toEqual([
      15, 17, 18, 22, 24, 28,
    ])
  })

  it('keeps every text size at or above its floor', () => {
    for (const [name, size] of sizes('--sh-size-')) {
      expect(size, name).toBeGreaterThanOrEqual(11)
    }
    // TV sizes are on the 1280 x 720 canvas; 12 px there is about 18 px at 1080p.
    for (const [name, size] of sizes('--sh-tv-size-')) {
      expect(size, name).toBeGreaterThanOrEqual(12)
    }
  })

  it('builds spacing from a 4 px base', () => {
    for (const [name, size] of sizes('--sh-gap-')) {
      expect(size % 4, name).toBe(0)
    }
  })
})
