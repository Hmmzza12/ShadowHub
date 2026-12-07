/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { resolve as resolvePath } from 'node:path'
import { describe, expect, it } from 'vitest'

const css = readFileSync(
  resolvePath(process.cwd(), 'src/components/shell/shell.css'),
  'utf8',
)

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

  it('puts the count badge on the icon corner, outside the 20 px icon', () => {
    const badge =
      /\.sh-sidebar\[data-mode='rail'\] \.sh-nav-item__count \{[^}]*\}/.exec(
        css,
      )![0]
    expect(badge).toMatch(/top: -\d+px/)
    expect(badge).toMatch(/right: -\d+px/)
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
