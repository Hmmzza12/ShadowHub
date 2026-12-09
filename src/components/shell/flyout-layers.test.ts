/// <reference types="node" />
import { readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  declarations,
  declarationsOf,
  readCss,
  rulesOf,
} from '@/test/css-rules'

/**
 * D72: the full sidebar (the flyout) in the five variants (Obsidian, Aurora Graphite, Aurora Silver, Studio
 * and Glass), and everything else that floats over the page. No screenshots: the rules are read.
 */
const shell = readCss('src/components/shell/shell.css')
const aurora = readCss('src/features/appearance/aurora-orbit.css')
const glass = readCss('src/features/appearance/glass/glass.css')

const zIndex = (css: string, selector: string) => {
  const found = [...declarations(css, selector).matchAll(/z-index:\s*(\d+)/g)]
  expect(found.length, `${selector} has a z-index`).toBeGreaterThan(0)
  return Number(found[found.length - 1]![1])
}

/** Every stylesheet of the app. */
function allCss(directory = resolve(process.cwd(), 'src')): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) return allCss(path)
    return entry.name.endsWith('.css') ? [path] : []
  })
}

describe('the full sidebar over the page, in every variant', () => {
  it('is above the page and the detail drawer, and below the menus and the toasts', () => {
    const host = zIndex(shell, '.sh-rail-host')
    expect(host).toBeGreaterThan(zIndex(shell, '.sh-pane'))
    expect(host).toBeLessThan(
      zIndex(readCss('src/components/menu/menu.css'), '.sh-menu'),
    )
    expect(host).toBeLessThan(
      zIndex(readCss('src/components/feedback/feedback.css'), '.sh-toasts'),
    )
    // And the sidebar is the top layer of the host.
    expect(zIndex(shell, '.sh-flyout')).toBeGreaterThan(0)
  })

  it('starts at the window edge and runs the full height of the page area, whatever is around the rail', () => {
    const flyout = declarations(shell, '.sh-flyout')
    for (const edge of ['top', 'bottom', 'left'])
      expect(flyout).toContain(`${edge}: calc(var(--sh-body-pad, 0px) * -1)`)
    // Aurora's floating rail sits 12 px in from the window; the sidebar reaches back over that space,
    // and keeps only its right corners round.
    const body = declarations(
      aurora,
      ":root[data-theme='aurora'] .sh-shell__body",
    )
    expect(body).toContain('--sh-body-pad: 12px')
    expect(body).toContain('padding: var(--sh-body-pad)')
    expect(
      declarations(aurora, ":root[data-theme='aurora'] .sh-flyout"),
    ).toContain('border-radius: 0 20px 20px 0')
    // No other theme puts space around the page area without saying so in the variable.
    for (const path of allCss()) {
      for (const rule of rulesOf(readCss(path))) {
        if (!rule.selectors.some((one) => /(^| )\.sh-shell__body$/.test(one)))
          continue
        const padding = /(?:^|[\s;])padding:\s*([^;]+);/.exec(rule.body)
        if (padding)
          expect(padding[1], path).toMatch(/^(0|var\(--sh-body-pad\))$/)
      }
    }
  })

  it('hides the rail while the sidebar covers it, after it has slid over it, and at once without motion', () => {
    const rail = declarations(shell, '.sh-rail-host > .sh-sidebar[inert]')
    expect(rail).toContain('visibility: hidden')
    // The slide takes 220 ms (sidebar.tsx); the rail goes once it is covered.
    expect(rail).toContain('transition: visibility 0s linear 240ms')
    expect(
      declarations(
        shell,
        ":root[data-motion='off'] .sh-rail-host > .sh-sidebar[inert]",
      ),
    ).toContain('transition: none')
  })

  it('is an opaque panel in Obsidian, Aurora (Graphite and Silver) and Studio: only Glass has see-through panel colours', () => {
    const seen: string[] = []
    for (const path of allCss()) {
      if (path.includes(join('glass', 'glass.css'))) continue
      for (const rule of rulesOf(readCss(path)))
        for (const found of rule.body.matchAll(
          /(--sh-(?:sunk|raise)):\s*([^;]+);/g,
        )) {
          seen.push(`${found[1]} ${found[2]}`)
          expect(found[2]!.trim(), `${found[1]} in ${path}`).toMatch(
            /^#[0-9a-f]{6}$/i,
          )
        }
    }
    // Obsidian, Aurora Graphite, Aurora Silver (light), Studio: at least one pair each.
    expect(seen.length).toBeGreaterThanOrEqual(8)
  })

  it('has no ancestor that would switch a Glass live blur off (a filter, an opacity, a mask, a clip-path, a blend)', () => {
    const breaks =
      /(?:^|[\s;])(?:filter|opacity|mask|mask-image|clip-path|mix-blend-mode|will-change|backdrop-filter)\s*:/
    // The rightmost part of the selector is an ancestor of the sidebar, menus and dialogs.
    const ancestor =
      /(?:^|[\s>])(?:\.sh-shell|\.sh-shell__body|\.sh-rail-host|body|html|#root|:root)(?:\[[^\]]*\])*$/
    for (const path of allCss())
      for (const rule of rulesOf(readCss(path)))
        if (rule.selectors.some((one) => ancestor.test(one)))
          expect(
            rule.body,
            `${rule.selectors.join(', ')} in ${path}`,
          ).not.toMatch(breaks)
  })
})

describe('Glass: one strong panel for everything that floats', () => {
  const tokens = declarations(glass, ":root[data-theme='glass']")

  it('is 82 % dark with a 30 px live blur, and a 1 px light edge inside', () => {
    expect(tokens).toContain('--glass-floating: rgb(14 14 18 / 82%)')
    expect(tokens).toContain('--glass-live-blur: blur(30px) saturate(1.15)')
    expect(tokens).toContain(
      '--glass-edge: inset 0 0 0 1px rgb(255 255 255 / 14%)',
    )
    // "Strong" makes the page's own panels more see-through; what floats stays strong.
    expect(
      declarations(
        glass,
        ":root[data-theme='glass'][data-glass-strength='strong']",
      ),
    ).not.toContain('--glass-floating')
  })

  it('is solid, with no blur, in performance mode, with a game running and on software rendering', () => {
    const solid = declarations(
      glass,
      ":root[data-theme='glass'][data-glass='solid']",
    )
    expect(solid).toMatch(/--glass-floating:\s*#[0-9a-f]{6};/i)
    expect(solid).toContain('--glass-live-blur: none')
  })

  it('is what the full sidebar, the menus, the dialogs, the palette, the toasts, the sheets and the quick menu are made of', () => {
    const floating = [
      '.sh-flyout > .sh-sidebar',
      '.sh-menu',
      '.sh-dialog',
      '.sh-palette',
      '.sh-toast',
      '.sh-session',
      // Shadow Mode's sheets and its quick menu (`.tv-sheet.tv-quick`).
      '.tv-sheet',
    ]
    for (const part of floating) {
      const rule = declarations(glass, `:root[data-theme='glass'] ${part}`)
      expect(rule, part).toContain('background: var(--glass-floating)')
      expect(rule, part).toContain('box-shadow: var(--glass-edge)')
      expect(rule, part).toContain('backdrop-filter: var(--glass-live-blur)')
      expect(rule, part).toContain(
        '-webkit-backdrop-filter: var(--glass-live-blur)',
      )
    }
    // The detail pane is a drawer over the page below 1280 px.
    const drawer = rulesOf(glass).find(
      (rule) =>
        rule.selectors.includes(":root[data-theme='glass'] .sh-pane") &&
        rule.body.includes('backdrop-filter'),
    )
    expect(drawer?.body).toContain('background: var(--glass-floating)')
    expect(declarationsOf(shell, '.sh-pane')).toContain('position: fixed')
  })
})
