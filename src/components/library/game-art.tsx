import type { ReactNode } from 'react'
import { CachedArtwork } from '@/features/library/cached-artwork'
import { cn } from '@/lib/utils'
import { initials } from './game-text'
import './library.css'

/** No art: the theme's own fallback with initials and the full name, never a broken image. */
export function ArtFallback({ title }: { title: string }) {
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
  title,
  greyed = false,
  badge,
  progress,
  className,
}: {
  coverId?: string | null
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
        fallback={<ArtFallback title={title} />}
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
