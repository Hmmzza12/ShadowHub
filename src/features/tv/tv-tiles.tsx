import { ArtFallback } from '@/components/library/game-art'
import { DetailStrip } from '@/components/library/detail-strip'
import { useUiPreferencesQuery } from '@/features/settings/ui-preferences'
import { formatPlaytime } from '@/components/library/game-text'
import { CachedArtwork } from '@/features/library/cached-artwork'
import { placeholderColour } from '@/features/library/cover-cache'
import type { LibraryItem } from '@/lib/ipc'
import { cn } from '@/lib/utils'
import { tvFocus } from './tv-focus'
import { openGame } from './tv-open'
import { playedFor, useArt } from './tv-data'
import './tv.css'

/**
 * D103, Spotlight's landscape focus: the game's background art with its logo, drawn over the cover and shown while
 * the tile is the focused one (the stylesheet widens the tile to 16:9). A game with no background art draws nothing,
 * so its tile stays a portrait cover.
 */
function LandscapeLayer({ game }: { game: LibraryItem }) {
  const hero = useArt(game.id, 'hero')
  const logo = useArt(game.id, 'logo')
  if (!hero) return null
  return (
    <span className="tv-cover__land" aria-hidden="true">
      <CachedArtwork id={hero} alt="" className="tv-cover__hero" skeleton />
      <span className="tv-cover__shade" />
      {logo ? (
        <CachedArtwork
          id={logo}
          alt=""
          className="tv-cover__logo"
          fallback={<b className="tv-cover__name">{game.title}</b>}
        />
      ) : (
        <b className="tv-cover__name">{game.title}</b>
      )}
    </span>
  )
}

/** A portrait 2:3 cover tile (D28: store covers, not squares cropped from hero art). */
export function TvCover({
  game,
  onOpen,
  onFocusGame,
  className,
  first = false,
  caption = true,
  detail = false,
  landscape = false,
}: {
  game: LibraryItem
  onOpen: () => void
  onFocusGame?: (game: LibraryItem) => void
  className?: string
  first?: boolean
  caption?: boolean
  /** D68: the Detailed strip under the art (the library's tiles only; Home rows have no room). */
  detail?: boolean
  /** Spotlight's landscape focus: the focused tile opens to the game's background art. */
  landscape?: boolean
}) {
  // D68 (I9): the Detailed library's strip under the art; Shadow Mode follows the same setting.
  const tiles = useUiPreferencesQuery().data?.libraryTiles
  const detailed = detail && caption && tiles === 'detailed'
  return (
    <button
      type="button"
      className={cn('tv-cover', className)}
      data-game-id={game.id}
      data-flip={game.id}
      data-cover-id={game.coverId ?? undefined}
      data-focus-default={first || undefined}
      aria-label={game.title}
      onFocus={() => {
        tvFocus.set(game)
        onFocusGame?.(game)
      }}
      onClick={(event) => openGame(event.currentTarget, game.id, onOpen)}
    >
      <span className="tv-cover__art">
        <CachedArtwork
          id={game.coverId}
          alt=""
          className="tv-cover__image"
          // D75: while the cover is on its way the tile is its colour, not black with a title; the title
          // tile is for a game that has no cover (or whose cover cannot be read).
          skeleton
          tint={placeholderColour([game.coverId], game.title)}
          fallback={
            <ArtFallback
              title={game.title}
              heroId={game.heroId}
              logoId={game.logoId}
            />
          }
        />
        {landscape ? <LandscapeLayer game={game} /> : null}
      </span>
      {detailed ? <DetailStrip item={game} className="tv-strip" /> : null}
      {caption ? (
        <span className="tv-cover__text">
          <span className="tv-cover__title">{game.title}</span>
          {detailed ? null : (
            <span className="tv-cover__meta">
              {playedFor(game)}
              {(game.achievementTotal ?? 0) > 0
                ? ` · ${game.achievementUnlocked ?? 0}/${game.achievementTotal}${
                    game.achievementSource === 'manual'
                      ? ' Manual'
                      : game.achievementSource === 'custom'
                        ? ' Custom'
                        : ''
                  }`
                : ''}
            </span>
          )}
        </span>
      ) : null}
    </button>
  )
}

/**
 * Studio's Library row (STV2): rank, small cover, title, store and time played, one game a line.
 * Same focus, data and open action as a cover tile.
 */
export function TvListRow({
  game,
  rank,
  onOpen,
  first = false,
}: {
  game: LibraryItem
  rank: number
  onOpen: () => void
  first?: boolean
}) {
  return (
    <button
      type="button"
      className="tv-list-row"
      data-game-id={game.id}
      data-flip={game.id}
      data-focus-default={first || undefined}
      aria-label={game.title}
      onFocus={() => tvFocus.set(game)}
      onClick={(event) => openGame(event.currentTarget, game.id, onOpen)}
    >
      <span className="tv-list-row__rank" aria-hidden="true">
        {String(rank).padStart(2, '0')}
      </span>
      <span className="tv-list-row__art">
        <CachedArtwork
          id={game.coverId}
          alt=""
          className="tv-cover__image"
          fallback={
            <ArtFallback
              title={game.title}
              heroId={game.heroId}
              logoId={game.logoId}
            />
          }
        />
      </span>
      <span className="tv-list-row__title">{game.title}</span>
      <span className="tv-list-row__store">
        {game.sources[0]?.sourceLabel ?? ''}
      </span>
      <span className="tv-list-row__time">
        {game.playedMs ? formatPlaytime(game.playedMs) : '–'}
      </span>
    </button>
  )
}

/**
 * A landscape card from the game's background art; a store without landscape art gets one built
 * from its cover (blurred fill, sharp cover on top).
 */
export function TvLandscape({
  game,
  onOpen,
  onFocusGame,
  className,
  first = false,
  progress,
  overlay = false,
}: {
  game: LibraryItem
  onOpen: () => void
  onFocusGame?: (game: LibraryItem) => void
  className?: string
  first?: boolean
  progress?: { label: string; ratio: number } | null
  /** D45 AU4: the title and line sit on the art, over a dark scrim. */
  overlay?: boolean
}) {
  const hero = useArt(game.id, 'hero')
  const text = progress ? (
    <span className="tv-landscape__progress">
      <span className="tv-meter" aria-hidden="true">
        <span style={{ width: `${Math.min(100, progress.ratio * 100)}%` }} />
      </span>
      {progress.label}
    </span>
  ) : (
    <span className="tv-landscape__meta">{playedFor(game)}</span>
  )
  return (
    <button
      type="button"
      className={cn('tv-landscape', className)}
      data-game-id={game.id}
      data-flip={game.id}
      data-cover-id={game.coverId ?? undefined}
      data-focus-default={first || undefined}
      aria-label={game.title}
      onFocus={() => {
        tvFocus.set(game)
        onFocusGame?.(game)
      }}
      onClick={(event) => openGame(event.currentTarget, game.id, onOpen)}
    >
      <span className="tv-landscape__art">
        {hero ? (
          <CachedArtwork
            id={hero}
            alt=""
            className="tv-landscape__image"
            skeleton
            tint={placeholderColour([hero, game.coverId], game.title)}
          />
        ) : (
          <span className="tv-landscape__built" aria-hidden="true">
            <CachedArtwork
              id={game.coverId}
              alt=""
              className="tv-landscape__blur"
              skeleton
              tint={placeholderColour([game.coverId], game.title)}
            />
            <CachedArtwork
              id={game.coverId}
              alt=""
              className="tv-landscape__cover"
              skeleton
              tint={placeholderColour([game.coverId], game.title)}
              fallback={
                <ArtFallback
                  title={game.title}
                  heroId={game.heroId}
                  logoId={game.logoId}
                />
              }
            />
          </span>
        )}
        {overlay ? (
          <span className="tv-landscape__text">
            <span className="tv-landscape__title">{game.title}</span>
            {text}
          </span>
        ) : null}
      </span>
      {overlay ? null : (
        <>
          <span className="tv-landscape__title">{game.title}</span>
          {text}
        </>
      )}
    </button>
  )
}
