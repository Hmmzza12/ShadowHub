import { afterEach, describe, expect, it, vi } from 'vitest'
import { moveFocus } from './spatial'

/**
 * D74: Shadow Mode scrolls the next tile into view, and only then gives it focus, so everything that reacts to
 * the focus (the ring that slides to the tile, the sound that tells a row from a move along one) sees the tile
 * where it will stay, not where it is about to be scrolled from.
 */
function tile(rect: { left: number; top: number }) {
  const button = document.createElement('button')
  button.getBoundingClientRect = () =>
    ({
      ...rect,
      x: rect.left,
      y: rect.top,
      width: 100,
      height: 150,
      right: rect.left + 100,
      bottom: rect.top + 150,
      toJSON: () => ({}),
    }) as DOMRect
  button.getClientRects = () => [{}] as unknown as DOMRectList
  button.scrollIntoView = vi.fn()
  return button
}

afterEach(() => {
  document.body.innerHTML = ''
})

describe('moving focus with a direction', () => {
  it('scrolls the tile to the nearest edge first and then focuses it without scrolling again', () => {
    const scope = document.createElement('div')
    scope.setAttribute('data-couch-scope', '')
    const a = tile({ left: 0, top: 0 })
    const b = tile({ left: 0, top: 600 })
    scope.append(a, b)
    document.body.appendChild(scope)
    a.focus()
    const calls: string[] = []
    ;(b.scrollIntoView as ReturnType<typeof vi.fn>).mockImplementation(() =>
      calls.push('scroll'),
    )
    const focus = b.focus.bind(b)
    b.focus = vi.fn((options?: FocusOptions) => {
      calls.push('focus')
      focus(options)
    })
    // The focus handler reads what the scroll has left.
    b.addEventListener('focus', () => calls.push('focused'))

    moveFocus('down')

    expect(calls).toEqual(['scroll', 'focus', 'focused'])
    expect(b.scrollIntoView).toHaveBeenCalledWith({
      block: 'nearest',
      inline: 'nearest',
    })
    expect(b.focus).toHaveBeenCalledWith({ preventScroll: true })
    expect(b).toHaveFocus()
  })
})
