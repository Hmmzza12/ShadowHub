/**
 * Keeps the focused item fully visible between the top bar and the hint bar (never under either) whenever it is in a
 * page that scrolls. The scrolling pages already end above the hint bar; this moves a page that scrolled an item
 * under the icon bar (or under the hint bar, at the very end) by just enough.
 */
const TOP_ICONS = 124
const TOP_TABS = 84
const BOTTOM = 56 + 12

export function keepFocusClear(element: HTMLElement) {
  const canvas = element.closest<HTMLElement>('.tv-canvas')
  if (!canvas || element.closest('dialog, .tv-sheet, .tv-hintbar, .tv-top'))
    return
  let scroller = element.parentElement
  while (scroller && scroller !== canvas) {
    const style = getComputedStyle(scroller)
    if (
      /(auto|scroll)/.test(style.overflowY) &&
      scroller.scrollHeight > scroller.clientHeight + 1
    )
      break
    scroller = scroller.parentElement
  }
  if (!scroller || scroller === canvas) return
  const frame = canvas.getBoundingClientRect()
  const scale = canvas.offsetHeight ? frame.height / canvas.offsetHeight : 1
  const icons =
    element.closest<HTMLElement>('.tv-shell')?.dataset.topbar === 'icons'
  const top = frame.top + (icons ? TOP_ICONS : TOP_TABS) * scale
  const bottom = frame.bottom - BOTTOM * scale
  const box = element.getBoundingClientRect()
  if (box.top < top) scroller.scrollTop -= (top - box.top) / scale
  else if (box.bottom > bottom)
    scroller.scrollTop += (box.bottom - bottom) / scale
}
