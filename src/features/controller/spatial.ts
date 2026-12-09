import type { Direction } from './input'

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
  return (
    document.querySelector('dialog[open]') ??
    document.querySelector('[data-couch-scope]')
  )
}
export function moveFocus(direction: Direction) {
  const scope = focusScope()
  if (!scope) return
  const items = focusables(scope)
  const current = document.activeElement
  const origin =
    current instanceof HTMLElement && scope.contains(current) ? current : null
  const next = origin
    ? nearest(
        origin.getBoundingClientRect(),
        items
          .filter((i) => i !== origin)
          .map((value) => ({ value, rect: value.getBoundingClientRect() })),
        direction,
      )
    : items[0]
  if (next) {
    // D74: the scroll comes first, so focus lands on a tile that is already where it will stay. What reacts to
    // the focus (the ring that slides to the tile, the sound that tells a row from a move along one) then
    // reads the place the tile has, not the one it is about to be scrolled away from.
    next.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    next.focus({ preventScroll: true })
  }
}
