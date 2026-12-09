/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { resolve as resolvePath } from 'node:path'
import { describe, expect, it } from 'vitest'

const css = readFileSync(
  resolvePath(process.cwd(), 'src/components/shell/shell.css'),
  'utf8',
)

/**
 * What the stylesheet declares for one selector: the bodies of every rule whose selector list has it (one of
 * the comma-separated selectors, whitespace and comments ignored). Throws when there is none.
 */
const declarations = (selector: string) => {
  const found: string[] = []
  for (const match of css.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
    const selectors = match[1]!
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .split(',')
      .map((one) => one.trim().replace(/\s+/g, ' '))
    if (selectors.includes(selector)) found.push(match[2]!)
  }
  if (found.length === 0) throw new Error(`no rule for ${selector}`)
  return found.join('\n')
}

describe('the desktop shell and its rails', () => {
  it('gives every part of the shell its own grid row, so an empty notice area cannot shift them', () => {
    // Without these the page slid into the notice row when there was no notice, and Studio's player bar
    // landed in a zero-height row below the window (the whole window then scrolled).
    for (const [selector, row] of [
      ['.sh-shell > .sh-titlebar', '1'],
      ['.sh-shell > .sh-banner-area', '2'],
      ['.sh-shell > .sh-player', '4'],
    ] as const) {
      expect(css).toMatch(
        new RegExp(
          `${selector.replaceAll('.', '\\.')} \\{\\s*grid-row: ${row};`,
        ),
      )
    }
    expect(css).toMatch(
      /\.sh-shell > \.sh-shell__body,\s*\.sh-shell > \.sh-shell__main \{\s*grid-row: 3;/,
    )
  })

  it('never scrolls the rail sideways or shows a scrollbar in it', () => {
    expect(css).toMatch(/\.sh-sidebar__scroll \{\s*overflow-x: hidden;/)
    const rail =
      /\.sh-sidebar\[data-mode='rail'\] \.sh-sidebar__scroll \{[^}]*\}/.exec(
        css,
      )![0]
    expect(rail).toContain('scrollbar-width: none')
    expect(css).toContain(
      ".sh-sidebar[data-mode='rail'] .sh-sidebar__scroll::-webkit-scrollbar",
    )
  })

  it('draws no count badges on the rail: counts stay in the full sidebar and in the names (D71)', () => {
    expect(
      declarations(".sh-sidebar[data-mode='rail'] .sh-nav-item__count"),
    ).toContain('display: none')
    // Nothing positions a badge on the icon's corner any more, and the zero marker that only the badge used is gone.
    expect(css).not.toMatch(/\.sh-nav-item__count \{[^}]*position: absolute/)
    expect(css).not.toContain('data-zero')
  })

  it('pins Settings to the bottom of the rail, just above the profile, and does not let it grow (D71)', () => {
    // A tile is flex: 1 in the full sidebar; left to that, Settings took half of the rail and floated mid-way.
    const gear = declarations(
      ".sh-sidebar[data-mode='rail'] .sh-rail__settings",
    )
    expect(gear).toContain('flex: none')
    expect(gear).toContain('margin: 0 auto 4px')
    // The scrolling list above it is the one part that grows.
    expect(declarations('.sh-sidebar__scroll')).toContain('flex: 1')
  })

  it('gives every control of the rail one 44 × 40 hit size (D71)', () => {
    for (const selector of [
      '.sh-rail__toggle',
      ".sh-sidebar[data-mode='rail'] .sh-nav-item",
      ":root .sh-sidebar[data-mode='rail'] .sh-profile",
    ]) {
      expect(declarations(selector), selector).toContain('width: 44px')
      expect(declarations(selector), selector).toContain('height: 40px')
    }
    // There is no card around the avatar: the profile is a tile like the others.
    expect(
      declarations(":root .sh-sidebar[data-mode='rail'] .sh-profile"),
    ).toContain('background: transparent')
  })

  it("keeps the active tile's bar inside the tile, straight and without a glow, so the rail cannot cut it off (D71)", () => {
    const tile =
      ":root:not([data-theme='aurora']) .sh-sidebar[data-mode='rail'] .sh-nav-item[aria-current='page']"
    // Obsidian's own bar is an inset shadow that follows the rounded corners; the rail's tile has the straight one.
    expect(declarations(tile)).toContain('box-shadow: none')
    const bar = declarations(tile + '::before')
    expect(bar).toContain("content: ''")
    expect(bar).toContain('left: 0')
    expect(bar).toContain('box-shadow: none')
    // Nothing is placed outside the tile, at the rail's edge, any more.
    expect(css).not.toMatch(
      /\.sh-sidebar\[data-mode='rail'\] \.sh-nav-item\[aria-current='page'\]::before \{[^}]*left: -\d/,
    )
  })

  it('spaces the rail by one rhythm: 8 px above and below every hairline, the hidden-games tail included (D71)', () => {
    for (const selector of [
      ".sh-sidebar[data-mode='rail'] .sh-section + .sh-section",
      ".sh-sidebar[data-mode='rail'] .sh-sidebar__tail",
    ]) {
      expect(declarations(selector), selector).toContain('margin-top: 8px')
      expect(declarations(selector), selector).toContain('padding-top: 8px')
    }
    // The list's own gap is off on the rail, so the group spacing is the only spacing.
    expect(
      declarations(".sh-sidebar[data-mode='rail'] .sh-sidebar__scroll"),
    ).toContain('gap: 0')
  })

  it('shows "Show details" in an edge strip of its own, never over the page', () => {
    expect(css).toMatch(
      /\.sh-shell__body:has\(> \.sh-pane-open\) \{\s*grid-template-columns: 64px minmax\(0, 1fr\) 44px;/,
    )
    const open = /\.sh-pane-open \{[^}]*\}/.exec(css)![0]
    expect(open).toContain('position: relative')
    expect(open).toContain('grid-column: 3')
    expect(open).not.toMatch(/right: \d+px/)
  })
})
