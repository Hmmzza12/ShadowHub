/**
 * D75: when a tile takes focus, the covers it is about to scroll to are asked for. This reads them from the
 * page, so it serves every screen of tiles in Shadow Mode (Home's rows and the Library's grid) alike.
 */

/** How many rows below the focused one are warmed, and how many tiles along the focused row. */
export const ROWS_AHEAD = 2
export const ALONG_THE_ROW = 8

/** A row of tiles on Home, and a row of the Library's grid. */
const ROWS = '.tv-library__row, .tv-row'
const COVER = '[data-cover-id]'

/**
 * The ids of the covers 1–2 rows below the focused tile and of the next few tiles along its own row, nearest
 * first, so what is needed soonest is asked for first. A tile whose row is not one of these (the Store, the
 * Wishlist) asks for none.
 */
export function coversAhead(tile: HTMLElement): string[] {
  const row = tile.closest<HTMLElement>(ROWS)
  if (!row) return []
  const scope =
    row.closest<HTMLElement>('.tv-screen, .tv-main') ?? row.ownerDocument.body
  const rows = [...scope.querySelectorAll<HTMLElement>(ROWS)]
  const idsOf = (tiles: Iterable<HTMLElement>) =>
    [...tiles].flatMap((one) =>
      one.dataset.coverId ? [one.dataset.coverId] : [],
    )
  const own = [...row.querySelectorAll<HTMLElement>(COVER)]
  const after = own.indexOf(tile) + 1
  const below = rows.slice(
    rows.indexOf(row) + 1,
    rows.indexOf(row) + 1 + ROWS_AHEAD,
  )
  return [
    ...idsOf(own.slice(after, after + ALONG_THE_ROW)),
    ...below.flatMap((next) =>
      idsOf(next.querySelectorAll<HTMLElement>(COVER)),
    ),
  ]
}
