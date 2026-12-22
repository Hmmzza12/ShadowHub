import { useQuery } from '@tanstack/react-query'
import { ArtFallback } from '@/components/library/game-art'
import { CachedArtwork } from '@/features/library/cached-artwork'
import { artPickerIpc } from '@/lib/art-picker-ipc'
import { cn } from '@/lib/utils'
import { SquareArt } from './square-art'
import './small-game-art.css'

/** Twice the picture's 48 px, so it stays sharp at 200 % Windows scaling. */
const SHARP = 96

/**
 * A game as a small square picture in a list: the person's own Square pick, else the game's icon when it is big
 * enough, else the top of its cover, else its letters. Nothing is stretched, and only rows on screen load one.
 */
export function SmallGameArt({
  gameId,
  title,
  coverId,
  className,
}: {
  gameId: string
  title: string
  coverId?: string | null
  className?: string
}) {
  // One list for the whole library; the icons themselves come from the same picture cache as covers.
  const icons = useQuery({
    queryKey: ['artwork', 'large-icons', SHARP],
    queryFn: async () => new Map(await artPickerIpc.largeIcons(SHARP)),
    staleTime: 5 * 60_000,
    retry: false,
  })
  const letters = <ArtFallback title={title} />
  const cover = (
    <CachedArtwork
      id={coverId}
      alt=""
      className="sh-smallart__cover"
      fallback={letters}
      skeleton
    />
  )
  const icon = icons.data?.get(gameId)
  return (
    <span className={cn('sh-smallart', className)} aria-hidden="true">
      <SquareArt
        gameId={gameId}
        fallback={
          icon ? (
            <CachedArtwork id={icon} alt="" fallback={cover} skeleton />
          ) : icons.isPending ? null : (
            cover
          )
        }
      />
    </span>
  )
}
