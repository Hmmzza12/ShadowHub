import { Icon } from '@/components/icons'
import { useArtDrift } from '@/features/motion/use-art-drift'
import { useEffect, useRef, useState } from 'react'
import { tvFocus } from './tv-focus'
import { useNavigate } from '@tanstack/react-router'
import { formatPlaytime } from '@/components/library/game-text'
import { SaveStatus } from '@/components/library/save-status'
import { gameFacts, useGameMetadata } from '@/features/details/details-data'
import { PlayAction } from '@/features/details/play-action'
import { usePrioritizeArt } from '@/features/library/library-data'
import { CachedArtwork } from '@/features/library/cached-artwork'
import type { LibraryItem } from '@/lib/ipc'
import {
  FAVORITE_HINT,
  PAGES_HINT,
  SEARCH_HINT,
  openQuickMenu,
  useArt,
  useHeroFacts,
  usePlayFocused,
  useTvGames,
  useTvSettings,
} from './tv-data'
import { Inspector, Shelf, Wall } from './tv-home-layouts'
import { TvLiveBackground } from './tv-live-background'
import { TvPan } from './tv-pan'
import { TvHints, type TvHint } from './tv-hints'
import { TvCover, TvLandscape } from './tv-tiles'
import './tv.css'

const HINTS: TvHint[] = [
  { action: 'confirm', label: 'Details' },
  { action: 'options', label: 'Play' },
  FAVORITE_HINT,
  SEARCH_HINT,
  PAGES_HINT,
  { action: 'menu', label: 'Menu' },
]

/**
 * Home (D44): Spotlight on Obsidian, Rows on Aurora, or the layout chosen in the quick menu
 * (Inspector, Shelf or Wall).
 */
export function TvHome() {
  const { layout } = useTvSettings()
  const recent = useTvGames('recent', 12)
  const all = useTvGames('all', 12)
  const favorites = useTvGames('favorites', 12)
  const continuing = recent.data?.items.length
    ? recent.data.items
    : (all.data?.items ?? [])
  const [focused, setFocused] = useState<LibraryItem | null>(null)
  usePrioritizeArt(
    [...continuing, ...(favorites.data?.items ?? [])].map((game) => game.id),
  )
  const navigate = useNavigate()
  const game = focused ?? continuing[0] ?? null
  // The quick menu (≡) acts on the game shown large, even before a tile has focus.
  useEffect(() => {
    tvFocus.setHero(game)
    return () => tvFocus.setHero(null)
  }, [game])
  const open = (item: LibraryItem) =>
    void navigate({ to: '/tv/game/$gameId', params: { gameId: item.id } })

  // Inspector and Wall play from their own lists.
  usePlayFocused(
    layout === 'inspector' || layout === 'wall'
      ? []
      : [...continuing, ...(favorites.data?.items ?? [])],
    open,
  )

  if (!recent.isPending && !all.isPending && !continuing.length)
    return (
      <section className="tv-screen tv-home">
        <div className="tv-empty" data-focus-default tabIndex={0}>
          <span className="tv-empty__icon" aria-hidden="true">
            <Icon name="grid" size={48} />
          </span>
          <h1>No games yet</h1>
          <p>
            Add games on the desktop: “Scan this PC” in the library finds the
            stores on this PC.
          </p>
        </div>
        <TvHints hints={[SEARCH_HINT, { action: 'menu', label: 'Menu' }]} />
      </section>
    )

  const continuingLabel = recent.data?.items.length
    ? 'Continue playing'
    : 'Your games'
  if (layout === 'inspector') return <Inspector open={open} />
  if (layout === 'wall') return <Wall open={open} />
  if (layout === 'shelf')
    return (
      <Shelf
        game={game}
        continuing={continuing}
        continuingLabel={continuingLabel}
        favorites={favorites.data?.items ?? []}
        onFocusGame={setFocused}
        open={open}
      />
    )
  return layout === 'rows' ? (
    <Rows
      game={game}
      continuing={continuing}
      continuingLabel={
        recent.data?.items.length ? 'Continue playing' : 'Your games'
      }
      favorites={favorites.data?.items ?? []}
      onFocusGame={setFocused}
      open={open}
    />
  ) : (
    <Spotlight
      game={game}
      continuing={continuing}
      continuingLabel={
        recent.data?.items.length ? 'Continue playing' : 'Your games'
      }
      onFocusGame={setFocused}
      open={open}
    />
  )
}

function Backdrop({ game }: { game: LibraryItem | null }) {
  const hero = useArt(game?.id, 'hero')
  const box = useRef<HTMLDivElement>(null)
  useArtDrift(box, hero)
  return (
    <div className="tv-backdrop" aria-hidden="true" ref={box}>
      {hero ? (
        <CachedArtwork id={hero} alt="" className="tv-backdrop__image" />
      ) : null}
      <TvLiveBackground gameId={game?.id} />
    </div>
  )
}

function Title({
  game,
  size,
}: {
  game: LibraryItem
  size: 'spotlight' | 'rows'
}) {
  const logo = useArt(game.id, 'logo')
  return (
    <h1 className={`tv-hero-title tv-hero-title--${size}`}>
      {logo ? (
        <CachedArtwork
          id={logo}
          alt={game.title}
          className="tv-hero-logo"
          fallback={<>{game.title}</>}
        />
      ) : (
        game.title
      )}
    </h1>
  )
}

/** Spotlight (NMain): the focused game fills the screen; a row of covers below. */
function Spotlight({
  game,
  continuing,
  continuingLabel,
  onFocusGame,
  open,
}: {
  game: LibraryItem | null
  continuing: LibraryItem[]
  continuingLabel: string
  onFocusGame: (game: LibraryItem) => void
  open: (game: LibraryItem) => void
}) {
  const navigate = useNavigate()
  const { landscapeFocus } = useTvSettings()
  const { facts, meta } = useHeroFacts(game)
  const main = facts.completion?.mainMinutes
  const left =
    game && main && (game.playedMs ?? 0) < main * 60_000
      ? `Main story · ${formatPlaytime(main * 60_000 - (game.playedMs ?? 0))} left`
      : null
  return (
    <section
      className={
        landscapeFocus
          ? 'tv-screen tv-home tv-spotlight tv-spotlight--land'
          : 'tv-screen tv-home tv-spotlight'
      }
      aria-label="Home"
    >
      <Backdrop game={game} />
      {game ? (
        <div className="tv-spotlight__hero">
          <Title game={game} size="spotlight" />
          <div className="tv-hero-meta">{meta}</div>
          <div className="tv-hero-chips">
            <span className="tv-chip">
              <SaveStatus status={game.saveStatus ?? 'local'} />
            </span>
            {left ? <span className="tv-chip">{left}</span> : null}
          </div>
          <div className="tv-hero-actions">
            <PlayAction game={game} size="hero" />
            <button
              type="button"
              className="tv-button"
              onClick={() => open(game)}
            >
              Details
            </button>
            <button
              type="button"
              className="tv-round"
              aria-label="More actions"
              onClick={openQuickMenu}
            >
              ···
            </button>
          </div>
        </div>
      ) : null}
      <div className="tv-row tv-spotlight__row">
        <div className="tv-row__label">{continuingLabel}</div>
        <div className="tv-row__items">
          {continuing.map((item, index) => (
            <TvCover
              key={item.id}
              game={item}
              first={index === 0}
              caption={false}
              landscape={landscapeFocus}
              className={item.id === game?.id ? 'tv-cover--focus' : undefined}
              onFocusGame={onFocusGame}
              onOpen={() => open(item)}
            />
          ))}
          <button
            type="button"
            className="tv-all"
            onClick={() => void navigate({ to: '/tv/library' })}
          >
            <Icon name="grid" size={24} />
            All games
          </button>
        </div>
      </div>
      <TvHints hints={HINTS} />
    </section>
  )
}

/** Rows (Rows.html): landscape cards to continue, then favorites as covers. */
function Rows({
  game,
  continuing,
  continuingLabel,
  favorites,
  onFocusGame,
  open,
}: {
  game: LibraryItem | null
  continuing: LibraryItem[]
  continuingLabel: string
  favorites: LibraryItem[]
  onFocusGame: (game: LibraryItem) => void
  open: (game: LibraryItem) => void
}) {
  const navigate = useNavigate()
  const { meta } = useHeroFacts(game)
  return (
    <section className="tv-screen tv-home tv-rows" aria-label="Home">
      <Backdrop game={game} />
      <TvPan>
        {game ? (
          <div className="tv-rows__hero">
            <Title game={game} size="rows" />
            <div className="tv-hero-meta">
              {meta}
              <span className="tv-chip">
                <SaveStatus status={game.saveStatus ?? 'local'} />
              </span>
            </div>
            <div className="tv-hero-actions">
              <PlayAction game={game} size="hero" />
              <button
                type="button"
                className="tv-button"
                onClick={() => open(game)}
              >
                Details
              </button>
            </div>
          </div>
        ) : null}
        <div className="tv-row tv-rows__continue">
          <div className="tv-row__head">
            <span className="tv-row__label">{continuingLabel}</span>
            <button
              type="button"
              className="tv-link"
              onClick={() => void navigate({ to: '/tv/library' })}
            >
              See all
            </button>
          </div>
          <div className="tv-row__items">
            {continuing.map((item, index) => (
              <ContinueCard
                key={item.id}
                game={item}
                first={index === 0}
                focused={item.id === game?.id}
                onFocusGame={onFocusGame}
                open={open}
              />
            ))}
          </div>
        </div>
        {favorites.length ? (
          <div className="tv-row tv-rows__favorites">
            <div className="tv-row__label">Favorites</div>
            <div className="tv-row__items">
              {favorites.map((item) => (
                <TvCover
                  key={item.id}
                  game={item}
                  caption={false}
                  onFocusGame={onFocusGame}
                  onOpen={() => open(item)}
                />
              ))}
            </div>
          </div>
        ) : null}
      </TvPan>
      <TvHints hints={HINTS} />
    </section>
  )
}

function ContinueCard({
  game,
  first,
  focused,
  onFocusGame,
  open,
}: {
  game: LibraryItem
  first: boolean
  focused: boolean
  onFocusGame: (game: LibraryItem) => void
  open: (game: LibraryItem) => void
}) {
  const metadata = useGameMetadata(game.id)
  const main = gameFacts(metadata.data).completion?.mainMinutes
  const progress =
    main && game.playedMs
      ? {
          label: `${formatPlaytime(game.playedMs)} of ${formatPlaytime(main * 60_000)}`,
          ratio: game.playedMs / (main * 60_000),
        }
      : null
  return (
    <TvLandscape
      game={game}
      first={first}
      className={focused ? 'tv-landscape--focus' : undefined}
      progress={progress}
      onFocusGame={onFocusGame}
      onOpen={() => open(game)}
    />
  )
}
