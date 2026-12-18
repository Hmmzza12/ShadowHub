import { useState, type ReactNode } from 'react'
import { gameFacts, useGameMetadata } from '@/features/details/details-data'
import { CachedArtwork } from '@/features/library/cached-artwork'
import { cn } from '@/lib/utils'
import { useVariantArt } from '@/features/artwork/variant-art'
import { ArtFallback } from './game-art'
import './landscape-art.css'

/**
 * 16:9 art for Aurora's landscape cards (D45 AU1, AU4): the person's Wide pick, else the game's selected background art; a
 * game without one gets a card built from its cover (blurred fill, sharp cover on top), as TV does.
 * Text laid over it (`children`) always sits on a dark scrim.
 */
export function LandscapeArt({
  gameId,
  coverId,
  title,
  greyed = false,
  className,
  badge,
  children,
}: {
  gameId: string
  coverId?: string | null
  title: string
  greyed?: boolean
  className?: string
  /** Badges keep full contrast on greyed art. */
  badge?: ReactNode
  children?: ReactNode
}) {
  const metadata = useGameMetadata(gameId)
  const hero = gameFacts(metadata.data).heroId
  // Round 3C: the person's Wide pick comes first; else the background; else the built card.
  const wide = useVariantArt(gameId, 'wide')
  // A Wide pick that will not draw (its file gone or unreadable) gives way to the background, never a
  // broken image.
  const [failed, setFailed] = useState<string | null>(null)
  const showWide = wide && wide !== failed
  return (
    <div className={cn('sh-landscape', greyed && 'sh-art--grey', className)}>
      {showWide ? (
        <span className="sh-landscape__image">
          <img
            src={wide}
            alt=""
            decoding="async"
            onError={() => setFailed(wide)}
          />
        </span>
      ) : hero ? (
        <CachedArtwork id={hero} alt="" className="sh-landscape__image" />
      ) : (
        <span className="sh-landscape__built" aria-hidden="true">
          <CachedArtwork id={coverId} alt="" className="sh-landscape__blur" />
          <CachedArtwork
            id={coverId}
            alt=""
            className="sh-landscape__cover"
            fallback={<ArtFallback title={title} />}
          />
        </span>
      )}
      {badge}
      {children ? <div className="sh-landscape__text">{children}</div> : null}
    </div>
  )
}
