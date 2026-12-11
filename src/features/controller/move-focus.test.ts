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

  describe('a vertical list (D98)', () => {
    /** A list whose items sit side by side or out of order on the screen: the list is still walked in order. */
    function list() {
      const scope = document.createElement('div')
      scope.setAttribute('data-couch-scope', '')
      const menu = document.createElement('div')
      menu.setAttribute('data-nav', 'vertical')
      const first = tile({ left: 0, top: 0 })
      const second = tile({ left: 300, top: 0 })
      const third = tile({ left: 0, top: 400 })
      const group = document.createElement('div')
      group.setAttribute('data-nav', 'row')
      const a = tile({ left: 0, top: 600 })
      const b = tile({ left: 120, top: 600 })
      group.append(a, b)
      menu.append(first, second, third, group)
      const beside = tile({ left: 700, top: 0 })
      scope.append(menu, beside)
      document.body.appendChild(scope)
      return { first, second, third, a, b, beside }
    }

    it('walks the items in order with Up and Down, even when one is beside the other', () => {
      const { first, second, third, a } = list()
      first.focus()
      moveFocus('down')
      expect(second).toHaveFocus()
      moveFocus('down')
      expect(third).toHaveFocus()
      moveFocus('down')
      expect(a).toHaveFocus()
      moveFocus('up')
      expect(third).toHaveFocus()
    })

    it('never goes sideways to another item of the list, but leaves it for what is beside it', () => {
      const { first, second, beside } = list()
      second.focus()
      moveFocus('left')
      expect(second).toHaveFocus()
      moveFocus('right')
      expect(beside).toHaveFocus()
      first.focus()
      moveFocus('right')
      expect(first).not.toHaveFocus()
      expect(second).not.toHaveFocus()
    })

    it('moves along a group with Left and Right and leaves it with Up and Down', () => {
      const { third, a, b } = list()
      a.focus()
      moveFocus('right')
      expect(b).toHaveFocus()
      moveFocus('up')
      expect(third).toHaveFocus()
      third.focus()
      moveFocus('down')
      expect(a).toHaveFocus()
    })
  })
})
