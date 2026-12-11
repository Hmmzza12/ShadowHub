import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { expect, it } from 'vitest'

/**
 * C3: the stored TV layout and library style (`tv_layout`, `tv_library_style`) belong to the person.
 * Only their own choice may write them: Settings › Appearance, the TV Settings page, and the TV quick
 * menu's Layout item. A theme change, opening Shadow Mode or visiting a page never does: the theme's
 * own default is used while nothing is stored. This lists every place that sets one, so a new
 * writer has to be noticed and justified here.
 */
const SRC = resolve(__dirname, '../..')

function sources(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name)
    if (entry.isDirectory()) return sources(path)
    return /\.(ts|tsx)$/.test(entry.name) && !/\.test\./.test(entry.name)
      ? [path]
      : []
  })
}

it('only the person’s own choices write the TV layout or library style', () => {
  const writers: string[] = []
  for (const file of sources(SRC)) {
    const text = readFileSync(file, 'utf8')
    for (const match of text.matchAll(
      /\b(tvLayout|tvLibraryStyle)\s*:\s*([^,}\n]+)/g,
    )) {
      // Types, defaults and "keep what is stored" are not writes.
      const value = match[2]!.trim()
      if (
        /^(TvLayout|TvLibraryStyle|null|settings\.\w+)/.test(value) ||
        value.includes('|')
      )
        continue
      writers.push(
        `${relative(SRC, file).split('\\').join('/')}: ${match[1]}: ${value}`,
      )
    }
  }
  expect(writers.sort()).toEqual([
    // Settings › Appearance › Shadow Mode (Home layout, Library style).
    'features/settings/appearance-page.tsx: tvLayout: layout',
    'features/settings/appearance-page.tsx: tvLibraryStyle: style',
    // The TV quick menu's Home layout row (A or the D-pad: the next or previous layout).
    'features/tv/tv-quick-menu.tsx: tvLayout: cycleLayout(layout',
    // The TV Settings page (a layout card chosen).
    // The Spotlight cards (with and without landscape focus).
    "features/tv/tv-settings.tsx: tvLayout: 'spotlight'",
    "features/tv/tv-settings.tsx: tvLayout: 'spotlight'",
    'features/tv/tv-settings.tsx: tvLayout: id',
    'features/tv/tv-settings.tsx: tvLayout: id as TvLayout',
  ])
})
