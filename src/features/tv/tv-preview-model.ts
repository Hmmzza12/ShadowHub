import type { Previewed } from './tv-preview'

/** The categories that show the preview: what they offer changes how Home looks. */
export const PREVIEW_CATEGORIES = new Set([
  'appearance',
  'theme',
  'layout',
  'topbar',
  'launch',
])

/**
 * What the preview draws while a row of Shadow Mode's settings has focus: the layout or top bar that row would
 * choose (before it is chosen), else what is chosen now.
 */
export function previewedFor(row: string | null, chosen: Previewed): Previewed {
  if (!row) return chosen
  if (row === 'layout-spotlight')
    return { ...chosen, layout: 'spotlight', landscape: false }
  if (row === 'layout-spotlight-landscape')
    return { ...chosen, layout: 'spotlight', landscape: true }
  const layout = /^layout-(inspector|shelf|wall|rows)$/.exec(row)?.[1]
  if (layout) return { ...chosen, layout: layout as Previewed['layout'] }
  const theme = /^theme-(.+)$/.exec(row)?.[1]
  if (theme) return { ...chosen, theme }
  if (row === 'topbar-icons') return { ...chosen, topBar: 'icons' }
  if (row === 'topbar-tabs') return { ...chosen, topBar: 'tabs' }
  return chosen
}
