import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, it } from 'vitest'

/**
 * D56: Studio's palette keeps WCAG 2.x AA. Text pairs need 4.5:1, status colours and the focus
 * accent 3:1 or better (they all reach 4.5). `--sh-text-3` is not used as body text on `--sh-raise-2`
 * (4.1:1), so that one pair only has to reach 3:1 (large text and UI parts).
 */
const css = readFileSync(resolve(__dirname, '../../index.css'), 'utf8')
const block = css.match(/:root\[data-theme='studio'\]\s*\{([^}]*)\}/)![1]!

function token(name: string): string {
  return block.match(new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6})`))![1]!
}

function luminance(hex: string) {
  const channel = (at: number) => {
    const value = parseInt(hex.slice(at, at + 2), 16) / 255
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5)
}

function ratio(a: string, b: string) {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (high! + 0.05) / (low! + 0.05)
}

const bg = ['--sh-background', '--sh-sunk', '--sh-raise', '--sh-raise-2']

it('the palette is the owner’s list', () => {
  expect(
    Object.fromEntries(
      [
        '--sh-background',
        '--sh-raise',
        '--sh-raise-2',
        '--sh-foreground',
        '--sh-text-2',
        '--sh-text-3',
        '--sh-accent',
        '--sh-accent-foreground',
        '--sh-saves',
        '--sh-warning',
        '--sh-problems',
        '--sh-line',
      ].map((name) => [name, token(name).toLowerCase()]),
    ),
  ).toEqual({
    '--sh-background': '#171715',
    '--sh-raise': '#1f1f1c',
    '--sh-raise-2': '#2a2925',
    '--sh-foreground': '#ece6d8',
    '--sh-text-2': '#b8b09f',
    '--sh-text-3': '#8e877a',
    '--sh-accent': '#5b8cff',
    '--sh-accent-foreground': '#0d0f14',
    '--sh-saves': '#9bd3ae',
    '--sh-warning': '#e5c07b',
    '--sh-problems': '#f08a6e',
    '--sh-line': '#2e2d29',
  })
})

it('keeps AA for every text pair on every surface', () => {
  for (const text of ['--sh-foreground', '--sh-text-2', '--sh-text-3']) {
    for (const surface of bg) {
      const needed =
        text === '--sh-text-3' && surface === '--sh-raise-2' ? 3 : 4.5
      expect(
        ratio(token(text), token(surface)),
        `${text} on ${surface}`,
      ).toBeGreaterThanOrEqual(needed)
    }
  }
  for (const status of [
    '--sh-accent',
    '--sh-saves',
    '--sh-warning',
    '--sh-problems',
  ]) {
    for (const surface of bg) {
      expect(
        ratio(token(status), token(surface)),
        `${status} on ${surface}`,
      ).toBeGreaterThanOrEqual(4.5)
    }
  }
  expect(
    ratio(token('--sh-accent-foreground'), token('--sh-accent')),
    'on-accent text',
  ).toBeGreaterThanOrEqual(4.5)
  expect(
    ratio(token('--sh-on-problems'), token('--sh-problems')),
    'on-problems text',
  ).toBeGreaterThanOrEqual(4.5)
})
