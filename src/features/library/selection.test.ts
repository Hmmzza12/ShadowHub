import { beforeEach, describe, expect, it } from 'vitest'
import type { LibraryItem } from '@/lib/ipc'
import { librarySelection as selection } from './selection'

const game = (id: string) => ({ id, title: id }) as LibraryItem
const list = (...ids: string[]) => ids.map(game)
const selected = () => selection.get().game?.id ?? null
const FAVORITES = 'favorites||name|false'

beforeEach(() => selection.reset())

describe('a game that leaves the list gives its place to the next one', () => {
  it('selects the next game after hiding or removing, and the one before at the end', () => {
    selection.refresh(list('a', 'b', 'c'), 'all')
    selection.select(game('b'))
    expect(selection.leave('b')).toBe(true)
    expect(selected()).toBe('c')
    selection.refresh(list('a', 'c'), 'all')
    expect(selection.leave('c')).toBe(true)
    expect(selected()).toBe('a')
    selection.refresh(list('a'), 'all')
    selection.leave('a')
    expect(selected()).toBeNull()
  })

  it('leaves the selection alone when another game goes', () => {
    selection.refresh(list('a', 'b', 'c'), 'all')
    selection.select(game('a'))
    expect(selection.leave('b')).toBe(false)
    expect(selected()).toBe('a')
    expect(selection.get().moved).toBe(0)
  })

  it('Undo selects the game again and asks for its place to be shown once', () => {
    selection.refresh(list('a', 'b', 'c'), 'all')
    selection.select(game('b'))
    selection.leave('b')
    selection.putBack(game('b'))
    expect(selected()).toBe('b')
    expect(selection.get().back).toBe('b')
    selection.shownAgain()
    expect(selection.get().back).toBeNull()
  })

  it('moves on when a changed favorite or status takes the game out of the list on show', () => {
    selection.refresh(list('a', 'b', 'c'), FAVORITES)
    selection.select(game('b'))
    expect(selection.shows('favorites', 'b')).toBe(true)
    selection.acted('b')
    // The change is saved; the list is read again a moment later.
    selection.refresh(list('a', 'b', 'c'), FAVORITES)
    expect(selected()).toBe('b')
    selection.refresh(list('a', 'c'), FAVORITES)
    expect(selected()).toBe('c')
  })

  it('stays on the game when the list itself changed (another filter), or nothing was done to the game', () => {
    selection.refresh(list('a', 'b', 'c'), FAVORITES)
    selection.select(game('b'))
    selection.acted('b')
    selection.refresh(list('x', 'y'), 'installed||name|false')
    expect(selected()).toBe('b')
    selection.reset()
    selection.refresh(list('a', 'b', 'c'), 'all')
    selection.select(game('b'))
    selection.refresh(list('a', 'c'), 'all')
    expect(selected()).toBe('b')
  })

  it('waits for the game’s own window to close before moving on', () => {
    selection.refresh(list('a', 'b', 'c'), FAVORITES)
    selection.select(game('b'))
    selection.hold('b')
    selection.refresh(list('a', 'c'), FAVORITES)
    expect(selected()).toBe('b')
    selection.release()
    expect(selected()).toBe('c')
  })
})
