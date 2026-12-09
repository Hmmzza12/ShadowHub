import { afterEach, describe, expect, it } from 'vitest'
import { ALONG_THE_ROW, ROWS_AHEAD, coversAhead } from './tv-warm'

/**
 * D75: when a tile takes focus, the covers 1–2 rows below it, and the next few tiles along its own row, are
 * asked for. These are the ids read from the page.
 */
function tile(id: string | null, parent: HTMLElement) {
  const button = document.createElement('button')
  button.className = 'tv-cover'
  if (id) button.dataset.coverId = id
  parent.appendChild(button)
  return button
}

/** The Library's grid: rows of six, as the virtualizer draws them. */
function library(rows: number) {
  const screen = document.createElement('section')
  screen.className = 'tv-screen'
  const tiles: HTMLElement[][] = []
  for (let r = 0; r < rows; r++) {
    const row = document.createElement('div')
    row.className = 'tv-library__row'
    screen.appendChild(row)
    tiles.push(Array.from({ length: 6 }, (_, c) => tile(`g${r * 6 + c}`, row)))
  }
  document.body.appendChild(screen)
  return tiles
}

afterEach(() => {
  document.body.innerHTML = ''
})

describe('the covers ahead of the focused tile', () => {
  it('are the two rows below it and the next tiles along its row, the nearest first', () => {
    const tiles = library(6)
    // The third tile of the second row (g8): along the row are g9, g10, g11, then rows 3 and 4 (g12 to g23).
    expect(coversAhead(tiles[1]![2]!)).toEqual([
      'g9',
      'g10',
      'g11',
      ...Array.from({ length: 12 }, (_, n) => `g${12 + n}`),
    ])
    expect(ROWS_AHEAD).toBe(2)
  })

  it('stop at the last row, and ask for nothing behind', () => {
    const tiles = library(3)
    const ids = coversAhead(tiles[2]![5]!)
    expect(ids).toEqual([])
    // Rows above are never asked for: they were on screen a moment ago.
    expect(coversAhead(tiles[1]![0]!)).toEqual([
      'g7',
      'g8',
      'g9',
      'g10',
      'g11',
      ...Array.from({ length: 6 }, (_, n) => `g${12 + n}`),
    ])
  })

  it('go no further along a long row than the next few', () => {
    const screen = document.createElement('section')
    screen.className = 'tv-screen'
    const row = document.createElement('div')
    row.className = 'tv-row'
    const items = document.createElement('div')
    items.className = 'tv-row__items'
    row.appendChild(items)
    screen.appendChild(row)
    document.body.appendChild(screen)
    const tiles = Array.from({ length: 30 }, (_, n) => tile(`h${n}`, items))
    const ids = coversAhead(tiles[3]!)
    expect(ids).toHaveLength(ALONG_THE_ROW)
    expect(ids[0]).toBe('h4')
    expect(ids.at(-1)).toBe(`h${3 + ALONG_THE_ROW}`)
  })

  it('serve Home’s rows the same way, and skip a tile that has no cover', () => {
    const screen = document.createElement('section')
    screen.className = 'tv-screen'
    const make = (ids: (string | null)[]) => {
      const row = document.createElement('div')
      row.className = 'tv-row'
      const items = document.createElement('div')
      items.className = 'tv-row__items'
      row.appendChild(items)
      screen.appendChild(row)
      return ids.map((id) => tile(id, items))
    }
    const first = make(['a1', 'a2'])
    make(['b1', null, 'b3'])
    make(['c1'])
    make(['d1'])
    document.body.appendChild(screen)
    expect(coversAhead(first[0]!)).toEqual(['a2', 'b1', 'b3', 'c1'])
  })

  it('are none for a tile that is not in a row of the Library or of Home (the Store, a menu)', () => {
    const loose = document.createElement('div')
    document.body.appendChild(loose)
    expect(coversAhead(tile('x1', loose))).toEqual([])
  })
})
