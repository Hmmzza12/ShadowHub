/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const css = readFileSync(
  resolve(process.cwd(), 'src/features/appearance/obsidian-rows.css'),
  'utf8',
)

describe('Obsidian rows (C4)', () => {
  it('gives every list row and nav item the Shadow Mode settings look: raised, with a lime left bar', () => {
    for (const name of [
      '.sh-nav-item',
      '.sh-settings__item',
      '.sh-row',
      '.sh-menu__item',
      '.sh-wl-row',
      '.tv-inspector__row',
      '.tv-quick__row',
      '.tv-set__row',
      '.tv-wishlist__row',
    ])
      expect(css).toContain(name)
    expect(css).toContain('inset 3px 0 0 var(--sh-accent)')
    expect(css).toContain('--sh-foreground) 7%, var(--sh-raise)')
  })

  it('is for Obsidian only and leaves cards and tiles on their ring', () => {
    const selectors = css.match(/^[^\n{]*:root\[[^\]]+\]/gm) ?? []
    expect(selectors.length).toBeGreaterThan(0)
    expect(css).not.toMatch(/data-theme='(aurora|studio)'/)
    for (const tile of [
      '.tv-cover',
      '.tv-landscape',
      '.sh-tile',
      '.tv-store-tile',
    ])
      expect(css).not.toContain(tile)
  })
})
