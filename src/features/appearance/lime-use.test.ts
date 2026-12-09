import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * D25: lime is for primary actions, focus, the active nav/tab/filter, positive reviews,
 * achievement progress and a favourite that is on. Text links use the text colour, underlined
 * on hover. This reads every stylesheet so a new rule that colours text lime is seen here.
 */
const SRC = resolve(__dirname, '../..')

function stylesheets(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name)
    if (entry.isDirectory()) return stylesheets(path)
    return entry.name.endsWith('.css') ? [path] : []
  })
}

/** Selectors whose rule sets `color: var(--sh-accent)`, as "file: selector". */
function limeText() {
  const found: string[] = []
  for (const file of stylesheets(SRC)) {
    const css = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    for (const match of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (/(^|[;\s])color:\s*var\(--sh-accent(?:-text)?\)/.test(match[2]!))
        for (const selector of match[1]!.split(','))
          found.push(
            `${relative(SRC, file).replace(/\\/g, '/')}: ${selector.trim()}`,
          )
    }
  }
  return found.sort()
}

describe('D25: where lime text is allowed', () => {
  it('colours text lime only for active, pressed, positive and selected states', () => {
    expect(limeText()).toEqual([
      // D54: the star of an achievement unlock card (achievement progress is lime, D25).
      'components/feedback/feedback.css: .sh-toast__star',
      // Active filter (the Installed toggle and other pressed pills).
      "components/library/library.css: .sh-pill[aria-pressed='true']",
      // The selected rows' check mark.
      'components/library/library.css: .sh-row__check',
      // A checked menu item's mark.
      'components/menu/menu.css: .sh-menu__check',
      // OB1 (ObsidianPremium.html): the CONTINUE label and the active row's icon.
      'components/shell/shell.css: .sh-continue__k',
      "components/shell/shell.css: .sh-nav-item[aria-current='page'] .sh-nav-item__icon",
      // ST9: the check marks in Studio's plan cards, in the one blue.
      "features/appearance/studio.css: :root[data-theme='studio'] .sh-pc li b",
      // Studio (D56): the active row's title and ▸ are the theme's one blue (active item).
      "features/appearance/studio.css: :root[data-theme='studio'] .sh-row--studio[aria-current='true'] .sh-row__no",
      "features/appearance/studio.css: :root[data-theme='studio'] .sh-row--studio[aria-current='true'] .sh-row__title",
      // Favourite on (★ pressed).
      "features/details/details.css: .sh-icon-btn[aria-pressed='true']",
      // Positive review.
      'features/details/details.css: .sh-review-chip',
      // Settings: the chosen option of a segmented choice (active state) and the "IN USE" chip.
      "features/settings/settings.css: .sh-seg__option[aria-checked='true']",
      'features/settings/settings.css: .sh-set-chip--accent',
      // D73: the open row's icon in the Settings list, as in the library's (active item).
      "features/settings/settings.css: .sh-settings__item[aria-current='page'] .sh-settings__icon",
      // Shadow Mode settings in Aurora: the category card's icon, as drawn on T3 (not text, not a link).
      // Year in review (C3 board): the recap card's eyebrow and its big figure; not links.
      'features/stats/stats.css: .sh-yir__big',
      'features/stats/stats.css: .sh-yir__eyebrow',
      // D60 (board 53): the quick menu's Favorite star while the game is a favourite, the icon of the
      // focused row, and the Shadow Mode icon in its header (icons, not text; active and on states).
      'features/tv/tv-quick-menu.css: .tv-quick__mode-icon',
      'features/tv/tv-quick-menu.css: .tv-quick__row:focus-visible svg',
      'features/tv/tv-quick-menu.css: .tv-quick__tile[data-on] svg',
      'features/tv/tv-settings.css: .tv-set__icon',
      // D63: the heart of a game that is on the wishlist (a selected state).
      'features/tv/tv-store-studio.css: .tv-srow__heart',
      // Favourite on, TV.
      "features/tv/tv.css: .tv-button[aria-pressed='true']",
      // TV "+ New collection" tile (Batch D board), an action, not a text link.
      'features/tv/tv.css: .tv-collection--new',
      // Positive review, TV.
      'features/tv/tv.css: .tv-review',
      // Active nav item (Search), TV.
      "features/tv/tv.css: .tv-top__search[aria-current='page']",
    ])
  })

  it('draws text links in the text colour, underlined on hover', () => {
    const css = readFileSync(join(SRC, 'features/details/details.css'), 'utf8')
    const link = /\.sh-link\s*\{([^}]*)\}/.exec(css)![1]!
    expect(link).toMatch(/color:\s*var\(--sh-foreground\)/)
    expect(css).toMatch(/\.sh-link:hover\s*\{[^}]*text-decoration:\s*underline/)
  })
})
