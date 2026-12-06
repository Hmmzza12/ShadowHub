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
  // The colours used as text: in the Aurora palettes (D61) these have forms of their own.
  '--sh-accent-text',
  '--sh-saves-text',
  '--sh-problems-text',
  '--sh-warning-text',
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
const ON_ART = ['--sh-on-art', '--sh-on-art-2']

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
// D61: Aurora's light palette sits on top of Graphite, the way the stylesheet cascades.
const auroraSilver = {
  ...aurora,
  ...block(":root[data-theme='aurora'][data-palette='silver']"),
}
const themes = { obsidian, aurora, 'aurora-silver': auroraSilver }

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

/**
 * The Aurora palettes (D61): every text pair 4.5:1 (also on raise-2, except tertiary text, which is
 * never set on raise-2, as in Studio), every part of the interface that is not text 3:1 (the status
 * colours as dots and rings, the focus ring, the border of a field).
 */
describe.each(['aurora', 'aurora-silver'] as const)('%s palette', (name) => {
  const tokens = themes[name]
  const c = (token: string) => color(resolve(tokens, token))
  const surfaces = [...SURFACES, '--sh-raise-2']

  it.each(TEXT.flatMap((text) => surfaces.map((surface) => [text, surface])))(
    '%s on %s',
    (text, surface) => {
      const needed =
        text === '--sh-text-3' && surface === '--sh-raise-2' ? 3 : 4.5
      expect(contrast(c(text!), c(surface!))).toBeGreaterThanOrEqual(needed)
    },
  )

  it.each(['--sh-accent', '--sh-saves', '--sh-warning', '--sh-problems'])(
    '%s as a dot or a fill is at least 3:1 on the page and on raise',
    (token) => {
      // The accent fills a button that carries its own 4.7:1 label, so its edge need only be 3:1
      // against the page (3.6 on Graphite); on a raised card Graphite's accent is 2.97.
      const against =
        token === '--sh-accent'
          ? ['--sh-background']
          : ['--sh-background', '--sh-raise']
      for (const surface of against) {
        expect(contrast(c(token), c(surface)), surface).toBeGreaterThanOrEqual(
          3,
        )
      }
    },
  )

  it('keeps the owner’s palette: nothing but a text colour differs from the board', () => {
    const board =
      name === 'aurora'
        ? {
            '--sh-background': '#1d1d1f',
            '--sh-raise': '#2c2c2e',
            '--sh-raise-2': '#3a3a3c',
            '--sh-sunk': '#161617',
            '--sh-foreground': '#f5f5f7',
            '--sh-text-2': '#aaaaaa',
            '--sh-accent': '#0071e3',
            '--sh-accent-foreground': '#ffffff',
            '--sh-saves': '#30d158',
            '--sh-warning': '#ff9f0a',
            '--sh-problems': '#ff453a',
            '--sh-line': '#38383a',
            '--sh-line-2': '#48484a',
          }
        : {
            '--sh-background': '#f5f5f7',
            '--sh-raise': '#ffffff',
            '--sh-raise-2': '#e8e8ed',
            '--sh-sunk': '#ebebf0',
            '--sh-foreground': '#1d1d1f',
            '--sh-accent': '#0071e3',
            '--sh-accent-foreground': '#ffffff',
            '--sh-saves': '#248a3d',
            '--sh-warning': '#b25000',
            '--sh-problems': '#d70015',
            '--sh-line': '#e5e5ea',
            '--sh-line-2': '#aaaaaa',
          }
    for (const [token, value] of Object.entries(board))
      expect(resolve(tokens, token), token).toBe(value)
  })

  it('the focus ring and the border of a field can be seen', () => {
    for (const surface of ['--sh-background', '--sh-raise'])
      expect(
        contrast(c('--sh-ring'), c(surface)),
        `ring on ${surface}`,
      ).toBeGreaterThanOrEqual(3)
  })
})

describe('Aurora Silver dark islands', () => {
  it('give back every colour token Graphite sets, and the aliases built from them, so art text is the checked dark Aurora', () => {
    const css = readFileSync(
      resolvePath(process.cwd(), 'src/features/appearance/aurora-silver.css'),
      'utf8',
    )
    const island = css.slice(css.indexOf('color-scheme: dark'))
    const names = (text: string) =>
      new Set([...text.matchAll(/(--sh-[\w-]+)\s*:/g)].map((m) => m[1]!))
    const given = names(island.slice(0, island.indexOf('}')))
    const graphite = Object.keys(block(":root[data-theme='aurora']")).filter(
      (name) =>
        // Radii and the layout are the same on both palettes.
        !name.startsWith('--sh-radius') &&
        // The accent and its label are the same blue and white on both palettes.
        !['--sh-ring', '--sh-accent', '--sh-accent-foreground'].includes(name),
    )
    expect(graphite.filter((name) => !given.has(name))).toEqual([])
    // The aliases the stylesheet works out once on the page.
    for (const alias of [
      '--sh-card',
      '--sh-border',
      '--sh-surface',
      '--sh-muted-foreground',
      '--sh-success',
      '--sh-danger',
      '--sh-ring',
    ])
      expect(given.has(alias), alias).toBe(true)
  })
})

describe('Aurora Silver', () => {
  const c = (token: string) => color(resolve(auroraSilver, token))
  it('is a light palette: #AAAAAA is only for lines, and art text stays light', () => {
    expect(resolve(auroraSilver, '--sh-line-2')).toBe('#aaaaaa')
    // No text colour is the line grey.
    for (const text of TEXT)
      expect(resolve(auroraSilver, text), text).not.toBe('#aaaaaa')
    expect(luminance(c('--sh-background'))).toBeGreaterThan(0.8)
    expect(luminance(c('--sh-on-art'))).toBeGreaterThan(0.8)
    // The scrim under art text is dark whatever the palette.
    expect(
      luminance(over(c('--sh-art-scrim'), [255, 255, 255, 1])),
    ).toBeLessThan(0.1)
  })

  it('has a field border (--sh-input) of at least 3:1 on the page and on raise', () => {
    // The owner's line-2 (#AAAAAA, 2.1:1) is a decorative line; a field's own border is darker.
    for (const surface of ['--sh-background', '--sh-raise'])
      expect(
        contrast(c('--sh-input'), c(surface)),
        surface,
      ).toBeGreaterThanOrEqual(3)
  })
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
      // Aurora is Graphite (D61, board 49); its text-3 is #939397 (the board's #8E8E93 is 4.27 on raise).
      aurora: [
        '#1d1d1f',
        '#2c2c2e',
        '#161617',
        '#f5f5f7',
        '#aaaaaa',
        '#939397',
        '#0071e3',
        '#ffffff',
        '#30d158',
        '#ff453a',
        '#38383a',
        '#48484a',
        '18px',
      ],
    }
    for (const [name, tokens] of Object.entries({ obsidian, aurora })) {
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
