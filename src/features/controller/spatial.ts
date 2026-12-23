import type { Direction } from './input'
import { centreInRow, rowOf } from './row-centre'

export interface Rect {
  left: number
  top: number
  width: number
  height: number
}
export function nearest<T>(
  origin: Rect,
  candidates: { value: T; rect: Rect }[],
  direction: Direction,
): T | undefined {
  const horizontal = direction === 'left' || direction === 'right'
  const sign = direction === 'left' || direction === 'up' ? -1 : 1
  const center = (r: Rect) => [r.left + r.width / 2, r.top + r.height / 2]
  const [x, y] = center(origin) as [number, number]
  let result: T | undefined
  let best = Infinity
  for (const candidate of candidates) {
    const [cx, cy] = center(candidate.rect) as [number, number]
    const primary = (horizontal ? cx - x : cy - y) * sign
    if (primary <= 1) continue
    const cross = Math.abs(horizontal ? cy - y : cx - x)
    const overlap =
      cross <=
      (horizontal
        ? origin.height + candidate.rect.height
        : origin.width + candidate.rect.width) /
        2
    const score = primary + cross * 3 + (overlap ? 0 : 10000)
    if (score < best) {
      best = score
      result = candidate.value
    }
  }
  return result
}
export function focusables(scope: Element): HTMLElement[] {
  return [
    ...scope.querySelectorAll<HTMLElement>(
      'button:not(:disabled),a[href],input:not(:disabled),select:not(:disabled),summary,[tabindex="0"]',
    ),
  ].filter(
    (el) => !el.closest('[hidden],[inert]') && el.getClientRects().length > 0,
  )
}
export function focusScope(): Element | null {
  // The last open dialog is the topmost: a picker opened over a window is the one the D-pad is scoped to.
  const dialogs = document.querySelectorAll('dialog[open]')
  return (
    dialogs[dialogs.length - 1] ?? document.querySelector('[data-couch-scope]')
  )
}
/**
 * The place a list of items is walked top to bottom: each focusable in turn, a group that sits side by side
 * (`data-nav="row"`, such as the games under "Jump back in") counting once, by its first item.
 */
function walk(list: Element): HTMLElement[] {
  const entries: HTMLElement[] = []
  const seen = new Set<Element>()
  for (const item of focusables(list)) {
    const group = item.closest('[data-nav="row"]')
    if (group && list.contains(group)) {
      if (seen.has(group)) continue
      seen.add(group)
    }
    entries.push(item)
  }
  return entries
}

/** Moves focus to an item and scrolls it into view, so what has focus is always seen. */
function land(next: HTMLElement) {
  // D74: the scroll comes first, so focus lands on a tile that is already where it will stay. What reacts to
  // the focus (the ring that slides to the tile, the sound that tells a row from a move along one) then
  // reads the place the tile has, not the one it is about to be scrolled away from.
  // A row that is moved along is the exception: it slides on so that what has focus comes to its middle, and the
  // ring follows its tile (it reads the tile's place at every step).
  const row = rowOf(next)
  const at = row?.scrollLeft ?? 0
  next.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  if (row) row.scrollLeft = at
  next.focus({ preventScroll: true })
  if (row) centreInRow(row, next)
}

/** The item closest to a place on the screen: where focus goes when the item that had it is gone. */
export function nearestTo(
  scope: Element,
  rect: Rect,
  skip?: Element | null,
): HTMLElement | undefined {
  const [x, y] = [rect.left + rect.width / 2, rect.top + rect.height / 2]
  let result: HTMLElement | undefined
  let best = Infinity
  for (const item of focusables(scope)) {
    if (item === skip) continue
    const box = item.getBoundingClientRect()
    const distance = Math.hypot(
      box.left + box.width / 2 - x,
      box.top + box.height / 2 - y,
    )
    if (distance < best) {
      best = distance
      result = item
    }
  }
  return result
}

/**
 * One step of the D-pad. By default it goes to the item nearest in that direction on the screen. Inside a
 * vertical list (`data-nav="vertical"`: the quick menu, the settings list, the tabs of a window) Up and Down
 * walk the list in order and never go sideways, and Left and Right never go to another item of the list: they
 * leave it, if there is something beside it. A group inside such a list (`data-nav="row"`) moves along itself
 * with Left and Right.
 */
export function moveFocus(direction: Direction) {
  const scope = focusScope()
  if (!scope) return
  const items = focusables(scope)
  const current = document.activeElement
  const origin =
    current instanceof HTMLElement && scope.contains(current) ? current : null
  if (!origin) {
    if (items[0]) land(items[0])
    return
  }
  let pool = items.filter((item) => item !== origin)
  const list = origin.closest<HTMLElement>('[data-nav="vertical"]')
  if (list) {
    const group = origin.closest<HTMLElement>('[data-nav="row"]')
    if (direction === 'up' || direction === 'down') {
      const entries = walk(list)
      const at = entries.indexOf(
        group && list.contains(group)
          ? (focusables(group)[0] ?? origin)
          : origin,
      )
      const next = entries[at + (direction === 'down' ? 1 : -1)]
      if (at >= 0 && next) {
        land(next)
        return
      }
    } else if (group && list.contains(group)) {
      // Along a group: only its own items.
      pool = pool.filter((item) => group.contains(item))
    }
    // Past the end of the list (or sideways out of it): only to what is not part of it.
    if (!(group && (direction === 'left' || direction === 'right')))
      pool = pool.filter((item) => !list.contains(item))
  }
  const next = nearest(
    origin.getBoundingClientRect(),
    pool.map((value) => ({ value, rect: value.getBoundingClientRect() })),
    direction,
  )
  if (next) land(next)
}
