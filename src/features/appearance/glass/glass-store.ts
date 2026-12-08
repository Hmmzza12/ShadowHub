import { useEffect } from 'react'

/**
 * The art Glass sits on: the background (else the cover) of the game the person is on, set by the screen
 * that knows it (the library's selected game, a game's page, the TV's focused tile). It keeps the last
 * one when a screen has none, so the room does not flash to slate between two games.
 */
let current: string | null = null
const listeners = new Set<() => void>()

export const glassFocus = {
  get: () => current,
  set: (artId: string | null) => {
    if (artId === null || artId === current) return
    current = artId
    for (const listener of listeners) listener()
  },
  subscribe: (listener: () => void) => {
    listeners.add(listener)
    return () => void listeners.delete(listener)
  },
}

/** The art id of a game: its background, else its cover. */
export function artOf(
  game: { heroId?: string | null; coverId?: string | null } | null | undefined,
) {
  return game?.heroId ?? game?.coverId ?? null
}

/** A screen says which game is current. */
export function useGlassGame(
  game: { heroId?: string | null; coverId?: string | null } | null | undefined,
) {
  const art = artOf(game)
  useEffect(() => glassFocus.set(art), [art])
}
