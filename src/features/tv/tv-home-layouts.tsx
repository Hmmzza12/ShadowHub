import { Icon } from '@/components/icons'
import { openGame } from './tv-open'
import { useEffect, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import {
  formatPlaytime,
  notReadyWords,
  storeLabel,
} from '@/components/library/game-text'
import { ArtFallback } from '@/components/library/game-art'
import { GameSaveStatus } from '@/components/library/save-status'
import { useSaveSummary } from '@/features/details/details-data'
import { PlayAction } from '@/features/details/play-action'
import { CachedArtwork } from '@/features/library/cached-artwork'
import { ago, useLibraryCounts } from '@/features/shell/shell-data'
import { useSaveFolderGone } from '@/features/saves/missing-folders'
import type { LibraryItem } from '@/lib/ipc'
import {
  FAVORITE_HINT,
  SEARCH_HINT,
  playedFor,
  useArt,
  useFilterCycle,
  useHeroFacts,
  usePlayFocused,
  useTvGames,
} from './tv-data'
import { TvStatCard } from './tv-details'
import { tvFocus } from './tv-focus'
import { TvHints } from './tv-hints'
import { OtherListHint } from '@/components/controller/action-key'
import { keptList } from './tv-return'
import { TvLiveBackground } from './tv-live-background'
import { TvPan } from './tv-pan'
import { TvCover } from './tv-tiles'
import './tv.css'

type HomeFilter = 'all' | 'installed' | 'favorites' | 'completed'
const INSPECTOR_FILTERS = [
  ['all', 'All'],
  ['installed', 'Installed'],
  ['favorites', 'Favorites'],
] as const
const WALL_FILTERS = [...INSPECTOR_FILTERS, ['completed', 'Completed']] as const

function Chips({
  filters,
  filter,
  setFilter,
}: {
  filters: readonly (readonly [HomeFilter, string])[]
  filter: HomeFilter
  setFilter: (filter: HomeFilter) => void
}) {
  const counts = useLibraryCounts().data
  return (
    <div className="tv-chips" role="tablist" aria-label="Filters">
      {filters.map(([id, label]) => (
        <button
          key={id}
          type="button"
          role="tab"
          tabIndex={-1}
          aria-selected={id === filter}
          className="tv-filter"
          onClick={() => setFilter(id)}
        >
          {label}
          {counts ? (
            <span className="tv-filter__count">
              {counts[id].toLocaleString()}
            </span>
          ) : null}
        </button>
      ))}
    </div>
  )
}

/** Playtime, achievements and main story; a card with no data stays out (D30). */
function Stats({
  game,
  playtime = true,
}: {
  game: LibraryItem
  playtime?: boolean
}) {
  const { facts } = useHeroFacts(game)
  const main = facts.completion?.mainMinutes
  const total = game.achievementTotal ?? 0
  return (
    <div className="tv-cards tv-home-stats">
      {playtime ? (
        <TvStatCard
          label="PLAYTIME"
          value={game.playedMs ? formatPlaytime(game.playedMs) : 'Not played'}
          line={
            game.lastPlayedAt
              ? `Last played ${ago(game.lastPlayedAt)}`
              : undefined
          }
        />
      ) : null}
      {total > 0 ? (
        <TvStatCard
          label="ACHIEVEMENTS"
          value={`${game.achievementUnlocked ?? 0} / ${total}`}
          ratio={(game.achievementUnlocked ?? 0) / total}
        />
      ) : null}
      {main ? (
        <TvStatCard
          label="MAIN STORY"
          value={
            playtime
              ? formatPlaytime(main * 60_000)
              : `${formatPlaytime(game.playedMs ?? 0)} of ${formatPlaytime(main * 60_000)}`
          }
          ratio={playtime ? undefined : (game.playedMs ?? 0) / (main * 60_000)}
        />
      ) : null}
    </div>
  )
}

function savesLine(saves: ReturnType<typeof useSaveSummary>) {
  if (saves.conflict) return 'Save conflict'
  if (!saves.snapshotCount) return 'Not backed up yet'
  return [
    saves.lastBackupAt ? `Last backup ${ago(saves.lastBackupAt)}` : null,
    `${saves.snapshotCount} ${saves.snapshotCount === 1 ? 'snapshot' : 'snapshots'}`,
    saves.lastSyncAt ? 'Cloud synced' : null,
  ]
    .filter(Boolean)
    .join(' · ')
}

/** Inspector (Inspector.html): a game list on the left, the focused game on the right. */
export function Inspector({ open }: { open: (game: LibraryItem) => void }) {
  const [filter, setFilter] = useState<HomeFilter>(
    () => (keptList() as HomeFilter | undefined) ?? 'all',
  )
  const games = useTvGames(filter, 60, 'recent')
  const items = games.data?.items ?? []
  const [focusedId, setFocusedId] = useState<string | null>(null)
  const game = items.find((item) => item.id === focusedId) ?? items[0] ?? null
  useEffect(() => {
    tvFocus.setHero(game)
    return () => tvFocus.setHero(null)
  }, [game])
  const total = useLibraryCounts().data?.all
  useFilterCycle(INSPECTOR_FILTERS, filter, setFilter)
  usePlayFocused(items, open)
  return (
    <section
      className="tv-screen tv-home tv-inspector"
      aria-label="Home"
      data-tv-view={filter}
    >
      <div className="tv-inspector__list">
        <div className="tv-row__head">
          <span className="tv-row__label">Library</span>
          {total !== undefined ? (
            <span className="tv-row__count">
              {total.toLocaleString()} {total === 1 ? 'game' : 'games'}
            </span>
          ) : null}
        </div>
        <Chips
          filters={INSPECTOR_FILTERS}
          filter={filter}
          setFilter={setFilter}
        />
        <div className="tv-inspector__rows" role="list" aria-label="Games">
          {items.map((item, index) => (
            <button
              key={item.id}
              type="button"
              role="listitem"
              className="tv-inspector__row"
              data-game-id={item.id}
              data-focus-default={index === 0 || undefined}
              aria-current={item.id === game?.id ? 'true' : undefined}
              onFocus={() => {
                tvFocus.set(item)
                setFocusedId(item.id)
              }}
              onClick={(event) =>
                openGame(event.currentTarget, item.id, () => open(item))
              }
            >
              <span className="tv-inspector__title">{item.title}</span>
              <span className="tv-inspector__meta">
                {storeLabel(item) ?? 'Personal'} ·{' '}
                {notReadyWords(item) ??
                  (item.playedMs
                    ? formatPlaytime(item.playedMs)
                    : 'Not played yet')}
              </span>
            </button>
          ))}
          {games.isSuccess && !items.length ? (
            <p className="tv-list-empty">
              Nothing here yet. <OtherListHint />
            </p>
          ) : null}
        </div>
      </div>
      {game ? <InspectorPreview game={game} open={open} /> : null}
      <TvHints
        hints={[
          { action: 'confirm', label: 'Details' },
          { action: 'options', label: 'Play' },
          FAVORITE_HINT,
          {
            action: 'previous',
            label: 'Filters',
            buttons: ['leftBumper', 'rightBumper'],
          },
          SEARCH_HINT,
          { action: 'menu', label: 'Menu' },
        ]}
      />
    </section>
  )
}

function InspectorPreview({
  game,
  open,
}: {
  game: LibraryItem
  open: (game: LibraryItem) => void
}) {
  const navigate = useNavigate()
  const hero = useArt(game.id, 'hero')
  const { facts } = useHeroFacts(game)
  const saves = useSaveSummary(game.id)
  const meta = [
    storeLabel(game) ?? 'Personal',
    facts.genres[0] ?? null,
    facts.releaseDate ? String(facts.releaseDate.getFullYear()) : null,
    notReadyWords(game) ?? 'Installed',
  ].filter(Boolean)
  return (
    <div className="tv-inspector__preview">
      <div className="tv-inspector__art" aria-hidden="true">
        {hero ? (
          <CachedArtwork id={hero} alt="" className="tv-inspector__image" />
        ) : (
          <CachedArtwork
            id={game.coverId}
            alt=""
            className="tv-inspector__image tv-inspector__image--cover"
            fallback={
              <ArtFallback
                title={game.title}
                heroId={game.heroId}
                logoId={game.logoId}
              />
            }
          />
        )}
        <TvLiveBackground gameId={game.id} />
      </div>
      <div className="tv-inspector__heading">
        <div>
          <div className="tv-inspector__name">{game.title}</div>
          <div className="tv-hero-meta">{meta.join(' · ')}</div>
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
      <Stats game={game} />
      <div className="tv-inspector__saves">
        <GameSaveStatus game={game} />
        <span className="tv-inspector__saves-line">{savesLine(saves)}</span>
        <button
          type="button"
          className="tv-button tv-button--small"
          onClick={() =>
            void navigate({
              to: '/tv/game/$gameId',
              params: { gameId: game.id },
              search: { tab: 'saves' },
            })
          }
        >
          Open saves
        </button>
      </div>
    </div>
  )
}

/** Shelf (Shelf.html): covers stand on a shelf, the focused one taller; favorites below. */
export function Shelf({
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
  const { meta } = useHeroFacts(game)
  const saves = useSaveSummary(game?.id ?? '')
  const gone = useSaveFolderGone(game?.id ?? '')
  return (
    <section className="tv-screen tv-home tv-shelf" aria-label="Home">
      <TvPan>
        <div className="tv-row tv-shelf__row">
          <div className="tv-shelf__label">{continuingLabel}</div>
          <div className="tv-row__items tv-shelf__items">
            {continuing.map((item, index) => (
              <TvCover
                key={item.id}
                game={item}
                first={index === 0}
                caption={false}
                className={item.id === game?.id ? 'tv-cover--focus' : undefined}
                onFocusGame={onFocusGame}
                onOpen={() => open(item)}
              />
            ))}
          </div>
          <div className="tv-shelf__board" aria-hidden="true" />
        </div>
        {game ? (
          <div className="tv-shelf__middle">
            <div className="tv-shelf__info">
              <div className="tv-inspector__name">{game.title}</div>
              <div className="tv-hero-meta">{meta}</div>
              <div className="tv-hero-chips">
                <span className="tv-chip">
                  <GameSaveStatus game={game} />
                  {saves.lastBackupAt && !gone
                    ? ` · backed up ${ago(saves.lastBackupAt)}`
                    : ''}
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
            <div className="tv-shelf__stats">
              <Stats game={game} playtime={false} />
            </div>
          </div>
        ) : null}
        {favorites.length ? (
          <div className="tv-row tv-shelf__favorites">
            <div className="tv-shelf__label">Favorites</div>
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
      <TvHints
        hints={[
          { action: 'confirm', label: 'Details' },
          { action: 'options', label: 'Play' },
          FAVORITE_HINT,
          SEARCH_HINT,
          { action: 'menu', label: 'Menu' },
        ]}
      />
    </section>
  )
}

/** Wall (Wall.html): every cover at once, most recently played first; Y searches. */
export function Wall({ open }: { open: (game: LibraryItem) => void }) {
  const navigate = useNavigate()
  const [filter, setFilter] = useState<HomeFilter>(
    () => (keptList() as HomeFilter | undefined) ?? 'all',
  )
  const games = useTvGames(filter, 48, 'recent')
  const items = games.data?.items ?? []
  const total = games.data?.total ?? 0
  const [focusedId, setFocusedId] = useState<string | null>(null)
  const game = items.find((item) => item.id === focusedId) ?? items[0] ?? null
  useEffect(() => {
    tvFocus.setHero(game)
    return () => tvFocus.setHero(null)
  }, [game])
  useFilterCycle(WALL_FILTERS, filter, setFilter)
  usePlayFocused(items, open)
  return (
    <section
      className="tv-screen tv-home tv-wall"
      aria-label="Home"
      data-tv-view={filter}
    >
      <div className="tv-wall__bar">
        <Chips filters={WALL_FILTERS} filter={filter} setFilter={setFilter} />
        <span className="tv-wall__sort">Recently played first</span>
      </div>
      <div className="tv-wall__grid">
        {items.map((item, index) => (
          <TvCover
            key={item.id}
            game={item}
            first={index === 0}
            caption={false}
            onFocusGame={(focused) => setFocusedId(focused.id)}
            onOpen={() => open(item)}
          />
        ))}
        {total > items.length ? (
          <button
            type="button"
            className="tv-all"
            onClick={() => void navigate({ to: '/tv/library' })}
          >
            <Icon name="grid" size={24} />
            All {total.toLocaleString()} games
          </button>
        ) : null}
        {games.isSuccess && !items.length ? (
          <p className="tv-list-empty">
            Nothing here yet. <OtherListHint />
          </p>
        ) : null}
      </div>
      {game ? (
        <div className="tv-wall__caption">
          <div className="tv-inspector__name">{game.title}</div>
          <div className="tv-hero-meta">
            {[
              storeLabel(game) ?? 'Personal',
              playedFor(game),
              (game.achievementTotal ?? 0) > 0
                ? `${game.achievementUnlocked ?? 0} / ${game.achievementTotal} achievements`
                : null,
            ]
              .filter(Boolean)
              .join(' · ')}{' '}
            <GameSaveStatus game={game} />
          </div>
        </div>
      ) : null}
      <TvHints
        hints={[
          { action: 'confirm', label: 'Details' },
          { action: 'options', label: 'Play' },
          {
            action: 'previous',
            label: 'Filters',
            buttons: ['leftBumper', 'rightBumper'],
          },
          FAVORITE_HINT,
          SEARCH_HINT,
        ]}
      />
    </section>
  )
}
