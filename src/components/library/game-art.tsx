import type { ReactNode } from 'react'
import { CachedArtwork } from '@/features/library/cached-artwork'
import { cn } from '@/lib/utils'
import { initials } from './game-text'
import './library.css'

/**
 * A game with no cover but with its own background gets a cover built from it (B4, the D28
 * approach): a centred portrait crop of the background with the logo, or the title in the theme's
 * display style, over a dark scrim at the bottom. The lettered tile is only for a game with no art
 * at all.
 */
function BackgroundCover({
  title,
  heroId,
  logoId,
}: {
  title: string
  heroId: string
  logoId?: string | null
}) {
  return (
    <span className="sh-art-bgcover">
      <CachedArtwork
        id={heroId}
        alt=""
        className="sh-art-bgcover__image"
        fallback={null}
      />
      <span className="sh-art-bgcover__scrim" aria-hidden="true" />
      <span className="sh-art-bgcover__title">
        {logoId ? (
          <CachedArtwork
            id={logoId}
            alt={title}
            className="sh-art-bgcover__logo"
            fallback={<b>{title}</b>}
          />
        ) : (
          <b>{title}</b>
        )}
      </span>
    </span>
  )
}

/**
 * No cover: one built from the game's background when it has one, else the theme's own fallback
 * with initials and the full name, never a broken image.
 */
export function ArtFallback({
  title,
  heroId,
  logoId,
}: {
  title: string
  heroId?: string | null
  logoId?: string | null
}) {
  if (heroId)
    return <BackgroundCover title={title} heroId={heroId} logoId={logoId} />
  return (
    <span className="sh-art-fallback">
      <b aria-hidden="true">{initials(title)}</b>
      <span>{title}</span>
    </span>
  )
}

/**
 * No background art: a tinted panel with the game's name set large and faint, so a hero is never
 * an empty box (D55: a generated tile is the last fallback for cover, background and logo; the
 * logo's fallback is the title text beside it).
 */
export function HeroFallback({ title }: { title: string }) {
  return (
    <span className="sh-hero-fallback" aria-hidden="true">
      <b>{title}</b>
    </span>
  )
}

/**
 * 2:3 cover art. Greyed art (not installed, other PC) greys only the picture; badges and progress
 * keep full contrast.
 */
export function GameArt({
  coverId,
  heroId,
  logoId,
  title,
  greyed = false,
  badge,
  progress,
  className,
}: {
  coverId?: string | null
  heroId?: string | null
  logoId?: string | null
  title: string
  greyed?: boolean
  badge?: ReactNode
  /** 0–100 while the store reports install progress. */
  progress?: number
  className?: string
}) {
  return (
    <div className={cn('sh-art', greyed && 'sh-art--grey', className)}>
      <CachedArtwork
        id={coverId}
        alt=""
        className="sh-art__image"
        fallback={<ArtFallback title={title} heroId={heroId} logoId={logoId} />}
      />
      {badge}
      {progress === undefined ? null : (
        <div className="sh-art__progress" aria-hidden="true">
          <div style={{ width: `${Math.max(0, Math.min(100, progress))}%` }} />
        </div>
      )}
    </div>
  )
}
