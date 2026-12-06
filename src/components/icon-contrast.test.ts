import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, it } from 'vitest'

/**
 * D58: sidebar icons are drawn in `--sh-text-2` on the sidebar's `--sh-sunk`, in every theme, and
 * that pair reaches 4.5:1. The tokens are read from the stylesheet so a palette change that breaks
 * it fails here. (Obsidian's are the `:root` ones; Aurora and Studio override them.)
 */
const css = readFileSync(resolve(__dirname, '../index.css'), 'utf8')

function block(selector: string): string {
  const start = css.indexOf(selector)
  const open = css.indexOf('{', start)
  return css.slice(open + 1, css.indexOf('}', open))
}

function token(theme: string, name: string, fallback?: string): string {
  const found = block(theme).match(new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6})`))
  if (found) return found[1]!
  if (!fallback) throw new Error(`${name} not found in ${theme}`)
  return fallback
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

const root = token(':root {', '--sh-text-2')
const themes = [
  [':root {', 'Obsidian'],
  [":root[data-theme='aurora'] {", 'Aurora'],
  [":root[data-theme='studio'] {", 'Studio'],
] as const

for (const [selector, name] of themes) {
  it(`${name}: sidebar icons (text-2 on the sidebar) reach 4.5:1`, () => {
    // A theme that does not set a token inherits Obsidian's.
    const icon = token(selector, '--sh-text-2', root)
    const sunk = token(selector, '--sh-sunk', token(':root {', '--sh-sunk'))
    expect(ratio(icon, sunk)).toBeGreaterThanOrEqual(4.5)
  })
}
