import { artOf, glassFocus } from '@/features/appearance/glass/glass-store'
import type { LibraryItem } from '@/lib/ipc'

/**
 * The game the TV focus is on (or the open details page's game), so the quick menu (≡) acts on
 * it. Screens set it when a game tile or page takes focus.
 */
let current: LibraryItem | null = null
/** The game Home shows large (its hero or preview): it counts as focused until a tile takes focus. */
let hero: LibraryItem | null = null

export const tvFocus = {
  get: () => current ?? hero,
  set: (game: LibraryItem | null) => {
    current = game
    // Glass follows the focused game (TV mode always uses the game's art).
    glassFocus.set(artOf(game))
  },
  setHero: (game: LibraryItem | null) => {
    hero = game
    if (current === null) glassFocus.set(artOf(game))
  },
}
