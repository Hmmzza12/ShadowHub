import type { ReactNode } from 'react'
import { useVariantArt } from './variant-art'

/**
 * A game's Square pick (Round 3C) where a square picture shows: the profile's favourite games and Studio's
 * album art in Shadow Mode. Without one, `fallback` (the cover, as before).
 */
export function SquareArt({
  gameId,
  className,
  fallback,
}: {
  gameId: string
  className?: string
  fallback: ReactNode
}) {
  const square = useVariantArt(gameId, 'square')
  if (!square) return <>{fallback}</>
  return (
    <img
      className={className}
      src={square}
      alt=""
      decoding="async"
      data-square-art
    />
  )
}
