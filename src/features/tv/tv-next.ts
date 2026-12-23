/**
 * Which game takes focus when the one that had it leaves its list (taken out of Favorites, shown again, removed): the
 * next one of the same list, or the one before it at the end. Known from the moment the game takes focus, because by
 * the time it is missed its tile, and often a menu over it, is gone.
 */
const LISTS =
  '.tv-library__scroller,.tv-row__items,.tv-inspector__rows,.tv-wall__grid,.tv-collections__games,.tv-search__games'

export interface GamePlace {
  gameId: string
  list: Element | null
  /** The other games of the list, the nearest to come first. */
  others: string[]
}

/** The place of a game's tile, or null for anything else. */
export function gamePlace(target: Element | null): GamePlace | null {
  const tile = target?.closest<HTMLElement>('[data-game-id]')
  if (!tile) return null
  const gameId = tile.dataset.gameId!
  const list = tile.closest(LISTS)
  const ids = [
    ...(list?.querySelectorAll<HTMLElement>('[data-game-id]') ?? []),
  ].map((one) => one.dataset.gameId!)
  const at = ids.indexOf(gameId)
  return {
    gameId,
    list,
    others: [...ids.slice(at + 1), ...ids.slice(0, Math.max(0, at)).reverse()],
  }
}

/** The tile to focus: the game itself if it is still there, else the next one. */
export function tileFor(place: GamePlace, main: Element | null) {
  const list = place.list?.isConnected ? place.list : main
  for (const id of [place.gameId, ...place.others]) {
    const tile = list?.querySelector<HTMLElement>(
      `[data-game-id="${CSS.escape(id)}"]`,
    )
    if (tile) return tile
  }
  return null
}
