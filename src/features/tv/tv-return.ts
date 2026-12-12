/**
 * B from a game's page returns to where the game was opened from: the same tab, the same row and the same tile. When a
 * game opens, the scroll of every scrolling list of the screen is kept (with the address); when the screen is back, the
 * lists are scrolled the same distance again as soon as they exist (a virtualised library draws its rows only then)
 * and the game's tile takes focus.
 */
interface Kept {
  gameId: string
  view: string
  scrolls: { key: string; top: number; left: number }[]
}

let kept: Kept | null = null

const scrolls = (root: ParentNode) => {
  const seen = new Map<string, number>()
  const found: { key: string; element: HTMLElement }[] = []
  for (const element of root.querySelectorAll<HTMLElement>('*')) {
    const style = getComputedStyle(element)
    const vertical =
      /(auto|scroll)/.test(style.overflowY) &&
      element.scrollHeight > element.clientHeight + 1
    const horizontal =
      /(auto|scroll)/.test(style.overflowX) &&
      element.scrollWidth > element.clientWidth + 1
    if (!vertical && !horizontal) continue
    const name = String(element.className)
    const index = seen.get(name) ?? 0
    seen.set(name, index + 1)
    found.push({ key: `${name}|${index}`, element })
  }
  return found
}

/** A game is opening: remember the screen it was opened from. */
export function rememberTvView(gameId: string) {
  const main = document.querySelector('.tv-main')
  kept = {
    gameId,
    view: window.location.hash,
    scrolls: main
      ? scrolls(main).map(({ key, element }) => ({
          key,
          top: element.scrollTop,
          left: element.scrollLeft,
        }))
      : [],
  }
}

/** Whether the game's tile is the one to focus again (for tests). */
export function keptView() {
  return kept
}

/** The screen is back: scroll its lists as they were and focus the game's tile (for about a second and a half at most). */
export function restoreTvView() {
  const wanted = kept
  if (!wanted || wanted.view !== window.location.hash) {
    kept = null
    return
  }
  const end = performance.now() + 1500
  const step = () => {
    const main = document.querySelector('.tv-main')
    if (kept !== wanted || !main) return
    const lists = new Map(scrolls(main).map((one) => [one.key, one.element]))
    for (const saved of wanted.scrolls) {
      const element = lists.get(saved.key)
      if (!element) continue
      element.scrollTop = saved.top
      element.scrollLeft = saved.left
    }
    const tile = main.querySelector<HTMLElement>(
      `[data-game-id="${CSS.escape(wanted.gameId)}"]`,
    )
    if (tile) {
      tile.focus({ preventScroll: true })
      tile.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      kept = null
      return
    }
    if (performance.now() < end) window.setTimeout(step, 80)
    else kept = null
  }
  step()
}
