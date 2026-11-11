import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { Menu, MenuItem } from './menu'
import { placeMenu } from './place-menu'

const view = { width: 1280, height: 800 }
const menu = { width: 220, height: 200 }

describe('placeMenu', () => {
  it('opens below its button when there is room', () => {
    const spot = placeMenu(
      { top: 100, bottom: 140, left: 300, right: 340 },
      menu,
      view,
      'start',
    )
    expect(spot).toEqual({
      placement: 'bottom',
      top: 146,
      left: 300,
      maxHeight: 320,
    })
  })

  it('flips above its button near the bottom edge', () => {
    const spot = placeMenu(
      { top: 700, bottom: 740, left: 300, right: 340 },
      menu,
      view,
      'start',
    )
    expect(spot.placement).toBe('top')
    expect(spot.top).toBe(700 - 6 - 200)
  })

  it('stays inside the window on both sides', () => {
    expect(
      placeMenu(
        { top: 100, bottom: 140, left: 1200, right: 1240 },
        menu,
        view,
        'start',
      ).left,
    ).toBe(1280 - 220 - 8)
    expect(
      placeMenu(
        { top: 100, bottom: 140, left: 4, right: 44 },
        menu,
        view,
        'end',
      ).left,
    ).toBe(8)
    // "end" lines the menu up with the button's right edge.
    expect(
      placeMenu(
        { top: 100, bottom: 140, left: 900, right: 940 },
        menu,
        view,
        'end',
      ).left,
    ).toBe(940 - 220)
  })

  it('scrolls a tall menu inside the room it has instead of leaving the window', () => {
    const spot = placeMenu(
      { top: 150, bottom: 190, left: 0, right: 40 },
      { width: 220, height: 900 },
      { width: 1280, height: 300 },
      'start',
    )
    expect(spot.placement).toBe('top')
    expect(spot.maxHeight).toBe(150 - 6 - 8)
    expect(spot.top).toBe(8)
  })
})

function Example() {
  return (
    <Menu label="More actions" trigger="···" triggerClassName="trigger">
      {(close) => (
        <>
          <MenuItem onSelect={close}>One</MenuItem>
          <MenuItem onSelect={close}>Two</MenuItem>
          <MenuItem onSelect={close}>Three</MenuItem>
        </>
      )}
    </Menu>
  )
}

describe('Menu', () => {
  it('draws its list at the top of the page, outside any clipping parent', () => {
    render(
      <div style={{ height: 40, overflow: 'hidden' }} data-testid="clip">
        <Example />
      </div>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'More actions' }))
    const list = screen.getByRole('menu', { name: 'More actions' })
    expect(list.parentElement).toBe(document.body)
    expect(screen.getByTestId('clip')).not.toContainElement(list)
    expect(list.dataset.placement).toBe('bottom')
    expect(screen.getAllByRole('menuitem')).toHaveLength(3)
    expect(screen.getByRole('menuitem', { name: 'One' })).toHaveFocus()
  })

  it('keeps arrow keys, Home, End and Esc, and gives focus back to its button', () => {
    render(<Example />)
    const button = screen.getByRole('button', { name: 'More actions' })
    fireEvent.click(button)
    const list = screen.getByRole('menu')
    fireEvent.keyDown(list, { key: 'End' })
    expect(screen.getByRole('menuitem', { name: 'Three' })).toHaveFocus()
    fireEvent.keyDown(list, { key: 'ArrowDown' })
    expect(screen.getByRole('menuitem', { name: 'One' })).toHaveFocus()
    fireEvent.keyDown(list, { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    expect(button).toHaveFocus()
  })

  it('closes on Tab with focus back on its button, so Tab goes on from there', () => {
    render(<Example />)
    const button = screen.getByRole('button', { name: 'More actions' })
    fireEvent.click(button)
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Tab' })
    expect(screen.queryByRole('menu')).toBeNull()
    expect(button).toHaveFocus()
  })

  it('stays inside a modal dialog, so it is drawn in the dialog’s top layer', () => {
    render(
      <dialog open>
        <Example />
      </dialog>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'More actions' }))
    expect(screen.getByRole('menu').parentElement?.tagName).toBe('DIALOG')
  })
})
