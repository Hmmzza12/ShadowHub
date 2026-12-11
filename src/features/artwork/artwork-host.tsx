import { ArtworkPicker } from './artwork-picker'
import { artworkPicker, useArtworkAsked } from './artwork-store'

/** Draws the artwork picker when something asked for it: on the desktop, or full size in Shadow Mode. */
export function ArtworkHost({ tv = false }: { tv?: boolean }) {
  const asked = useArtworkAsked()
  return asked ? (
    <ArtworkPicker
      key={asked.game.id}
      game={asked.game}
      first={asked.kind}
      tv={tv}
      onClose={artworkPicker.close}
    />
  ) : null
}
