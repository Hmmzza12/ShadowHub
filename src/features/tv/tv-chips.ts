/**
 * D82: Down from the top tabs lands on the filter chips (All, Installed, Favorites, …) when the screen has
 * them, on the one that is selected. Left to the pad's geometry, Down went to the nearest game below the tab
 * and passed over the chips, which were reachable only from the side.
 */
const ROW = '.tv-filters, .tv-chips'

/** The chip Down from a tab should focus on this screen, or null when there is no row of chips to go to. */
export function filterChip(scope: Element): HTMLElement | null {
  const rows = scope.querySelectorAll<HTMLElement>(ROW)
  for (const row of rows) {
    // A row that is out of reach (the Store's lists while its search is open) is passed over.
    if (row.closest('[inert],[hidden]')) continue
    const chip =
      row.querySelector<HTMLElement>('[aria-selected="true"]') ??
      row.querySelector<HTMLElement>('button:not(:disabled)')
    if (chip && chip.getClientRects().length > 0) return chip
  }
  return null
}
