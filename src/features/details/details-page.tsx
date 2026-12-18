import { HeroFallback } from '@/components/library/game-art'
import { flyCoverHome, flyCoverIn } from '@/features/motion/pack-2'
import {
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import { useQuery } from '@tanstack/react-query'
import { useSourceDescriptors } from '@/features/library/library-data'
import { useCollections } from '@/features/shell/shell-data'
import {
  backLocation,
  gameOrigin,
  originLabel,
} from '@/features/navigation/game-origin'
import { useNavigate, useParams, useSearch } from '@tanstack/react-router'
import { Button } from '@/components/feedback/button'
import { useGlassGame } from '@/features/appearance/glass/glass-store'
import { SaveStatus } from '@/components/library/save-status'
import {
  addedByYou,
  formatPlaytime,
  preferredSource,
  storeLabel,
} from '@/components/library/game-text'
import { StoreMark } from '@/components/library/store-mark'
import { AchievementPanel } from '@/features/library/achievement-panel'
import { CachedArtwork } from '@/features/library/cached-artwork'
import { GameSaves } from '@/features/saves/game-saves'
import { libraryIpc, type GameExtras, type LibraryItem } from '@/lib/ipc'
import { rateSheet } from '@/features/rating/rate-store'
import { CollectionsMenu, FavoriteButton, MoreMenu } from './details-actions'
import { InformationCard, SavesCard } from './details-cards'
import type { GameOverview as GameOverviewData } from '@/lib/overview-ipc'
import { OverviewMedia } from './overview-media'
import {
  AchievementsCard,
  LanguagesCard,
  RequirementsCard,
  YourProgressCard,
} from './overview-panels'
import { NewsCard } from './news-card'
import { StoreMatchNote } from './store-match-note'
import {
  gameFacts,
  sentenceCase,
  useGame,
  useGameExtras,
  useGameOverview,
  useGameInfo,
  useAchievements,
  useGameMetadata,
  type GameFacts,
} from './details-data'
import { PlayAction } from './play-action'
import { InstalledChip, SessionsChart, SpecStrip } from './details-spec'
import { SessionTracks } from './session-tracks'
import { GameRings } from './progress-rings'
import { ringsToShow } from './progress-rings-data'
import {
  useIsAurora,
  useIsStudio,
} from '@/features/appearance/appearance-context'
import { ago } from '@/features/shell/shell-data'
import { AnimatedArt } from '@/features/artwork/animated-art'
import './details.css'

export type DetailsTab = 'overview' | 'achievements' | 'saves' | 'news'
const TABS: [DetailsTab, string][] = [
  ['overview', 'Overview'],
  ['achievements', 'Achievements'],
  ['saves', 'Saves'],
  ['news', 'News'],
]

/**
 * Game details (N-DesktopDetails): hero with Play, ★, Collections and ··· (D31), tabs, and the
 * Saves, Achievements and Information cards. Prose keeps to about 70 characters a line.
 */
export function DetailsPage() {
  const { gameId } = useParams({ strict: false }) as { gameId: string }
  const search = useSearch({ strict: false }) as { tab?: DetailsTab }
  const navigate = useNavigate()
  const aurora = useIsAurora()
  const game = useGame(gameId)
  useGlassGame(game.data)
  const metadata = useGameMetadata(gameId)
  // Steam reviews and news are asked for here only, not from the pane or the grid.
  const extras = useGameExtras(gameId)
  const overview = useGameOverview(gameId)
  const info = useGameInfo(gameId)
  const revision = useQuery({
    queryKey: ['library', 'revision'],
    queryFn: libraryIpc.revision,
    retry: false,
  })
  // Back goes to the view the game was opened from (its list, filter and search), and names it.
  const collections = useCollections()
  const sources = useSourceDescriptors()
  const target = backLocation(gameOrigin.get())
  const backLabel = originLabel(target, {
    collections: new Map(
      (collections.data ?? []).map((one) => [one.id, one.name]),
    ),
    sources: new Map(
      (sources.data ?? []).map((one) => [
        one.sourceInstanceId,
        one.displayName,
      ]),
    ),
  })
  const back = () => {
    void navigate({
      to: target.pathname as never,
      search: target.search as never,
    })
    // The game is the one in focus again in the list it came from.
    if (target.pathname === '/library')
      window.setTimeout(() => {
        const tile = document.querySelector<HTMLElement>(
          `.sh-shell__main [data-flip="${CSS.escape(gameId)}"]`,
        )
        tile?.focus({ preventScroll: true })
        tile?.scrollIntoView({ block: 'nearest' })
      }, 60)
  }

  if (game.isPending)
    return (
      <div className="sh-details" aria-busy="true">
        <div className="sh-hero sh-hero--loading" />
      </div>
    )
  if (!game.data)
    return (
      <div className="sh-details sh-details--missing">
        <h1>This game isn’t in your library</h1>
        <p className="sh-why">
          It may have been merged with another entry or removed by a store scan.
        </p>
        <Button variant="secondary" onClick={back}>
          Back to {backLabel === 'Library' ? 'the library' : backLabel}
        </Button>
      </div>
    )

  const item = game.data
  const facts = gameFacts(metadata.data, info.data)
  const tab = TABS.some(([id]) => id === search.tab) ? search.tab! : 'overview'
  return (
    <article className="sh-details" aria-labelledby="details-title">
      <Hero
        game={item}
        facts={facts}
        extras={extras.data}
        onBack={back}
        backLabel={backLabel}
        flyHome={target.pathname === '/library'}
        actions={
          <>
            <PlayAction game={item} size="hero" />
            <FavoriteButton game={item} details={metadata.data} />
            <button
              type="button"
              className="sh-hero-btn"
              onClick={() => rateSheet.open(item)}
            >
              Rate
            </button>
            <CollectionsMenu game={item} />
            <MoreMenu
              game={item}
              details={metadata.data}
              revision={revision.data ?? 0}
            />
          </>
        }
      />
      {/* D45 AU2: Aurora shows the key numbers as rings on the Overview instead. */}
      {aurora ? null : <SpecStrip game={item} facts={facts} />}
      <div className="sh-details__body">
        <div className="sh-details__main">
          <Tabs
            tab={tab}
            onTab={(next) =>
              void navigate({
                to: '/game/$gameId',
                params: { gameId },
                search: next === 'overview' ? {} : { tab: next },
                replace: true,
              })
            }
          />
          <div
            role="tabpanel"
            id={`details-panel-${tab}`}
            aria-labelledby={`details-tab-${tab}`}
            className="sh-details__panel"
          >
            {tab === 'overview' ? (
              <Overview
                game={item}
                facts={facts}
                extras={extras.data}
                overview={overview.data}
                rings={aurora}
              />
            ) : tab === 'achievements' ? (
              <AchievementPanel
                gameId={gameId}
                title={item.title}
                store={storeLabel(item)}
                epicTitle={
                  item.sources.some((source) => source.sourceTypeId === 'epic')
                    ? item.title
                    : null
                }
              />
            ) : tab === 'saves' ? (
              <GameSaves game={item} />
            ) : (
              <NewsCard game={item} extras={extras.data} />
            )}
          </div>
        </div>
        <aside className="sh-details__side" aria-label="At a glance">
          <YourProgressCard game={item} />
          <AchievementsCard game={item} />
          <SavesCard game={item} />
          <InformationCard
            game={item}
            facts={facts}
            controller={overview.data?.controller ?? null}
          />
          <RequirementsCard overview={overview.data} />
          <LanguagesCard overview={overview.data} />
        </aside>
      </div>
    </article>
  )
}

function Hero({
  game,
  facts,
  extras,
  onBack,
  backLabel,
  flyHome,
  actions,
}: {
  game: LibraryItem
  facts: GameFacts
  extras: GameExtras | undefined
  onBack: () => void
  backLabel: string
  /** The cover shrinks back into its tile (only where the view it returns to has the tile). */
  flyHome: boolean
  actions: ReactNode
}) {
  const store = storeLabel(game)
  const source = preferredSource(game)
  const meta = [
    store,
    facts.releaseDate ? String(facts.releaseDate.getFullYear()) : null,
    facts.genres[0] ?? null,
    game.playedMs ? `${formatPlaytime(game.playedMs)} played` : null,
  ].filter(Boolean)
  // OB2: STORE · YEAR · GENRES above the title.
  const eyebrow = [
    store,
    facts.releaseDate ? String(facts.releaseDate.getFullYear()) : null,
    ...facts.genres.slice(0, 2),
  ]
    .filter((part): part is string => !!part)
    .map((part) => part.toUpperCase())
  const art = facts.heroId ?? facts.coverId ?? game.coverId
  // D66 (14): the cover pressed on the library flies into the page; Back flies it home again.
  const heroArt = useRef<HTMLDivElement>(null)
  // Animated SteamGridDB art plays while the header is hovered or focused (or always, as set).
  const [heroEngaged, setHeroEngaged] = useState(false)
  // Before the first paint, so the page is never drawn once at full opacity before its fade starts.
  useLayoutEffect(() => {
    if (heroArt.current) void flyCoverIn(game.id, heroArt.current)
    // Once, when the page opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  return (
    <section
      className="sh-hero"
      onPointerEnter={() => setHeroEngaged(true)}
      onPointerLeave={() => setHeroEngaged(false)}
      onFocus={() => setHeroEngaged(true)}
      onBlur={() => setHeroEngaged(false)}
    >
      <div
        className="sh-hero__art"
        aria-hidden="true"
        data-play-art
        ref={heroArt}
      >
        {art ? (
          <CachedArtwork
            id={art}
            alt=""
            className="sh-hero__image"
            fade
            fallback={<HeroFallback title={game.title} />}
          />
        ) : (
          <HeroFallback title={game.title} />
        )}
        {art ? (
          <AnimatedArt
            gameId={game.id}
            kind={facts.heroId ? 'hero' : 'cover'}
            engaged={heroEngaged}
          />
        ) : null}
      </div>
      <button
        type="button"
        className="sh-hero__back"
        onClick={() => {
          if (flyHome && heroArt.current)
            void flyCoverHome(game.id, heroArt.current)
          onBack()
        }}
      >
        <svg
          aria-hidden="true"
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
        >
          <path d="M15 6l-6 6 6 6" />
        </svg>
        {backLabel}
      </button>
      <div className="sh-hero__content">
        {eyebrow.length ? (
          <p className="sh-hero__eyebrow">
            {/* D87: the store's own mark before its name. */}
            {source ? (
              <StoreMark
                source={source.sourceTypeId}
                label={source.sourceLabel}
              />
            ) : null}
            <span>{eyebrow.join(' · ')}</span>
          </p>
        ) : null}
        <h1 id="details-title" className="sh-hero__title">
          {facts.logoId ? (
            <CachedArtwork
              id={facts.logoId}
              alt={game.title}
              className="sh-hero__logo"
              fallback={<>{game.title}</>}
            />
          ) : (
            game.title
          )}
        </h1>
        <div className="sh-hero__meta">
          {meta.join(' · ')}
          {extras?.reviews ? (
            <span className="sh-review-chip">
              {sentenceCase(extras.reviews.description)} ·{' '}
              {extras.reviews.percent}% of{' '}
              {extras.reviews.total.toLocaleString()}{' '}
              {extras.reviews.total === 1 ? 'review' : 'reviews'} · Steam
            </span>
          ) : null}
          <span className="sh-pill-chip">
            <SaveStatus status={game.saveStatus ?? 'local'} />
          </span>
          <InstalledChip gameId={game.id} />
        </div>
        <div className="sh-hero__actions">
          {actions}
          {game.lastPlayedAt ? (
            <span className="sh-hero__last">
              Last played {ago(game.lastPlayedAt)}
            </span>
          ) : null}
        </div>
      </div>
    </section>
  )
}

function Tabs({
  tab,
  onTab,
}: {
  tab: DetailsTab
  onTab: (tab: DetailsTab) => void
}) {
  const list = useRef<HTMLDivElement>(null)
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const at = TABS.findIndex(([id]) => id === tab)
    const step =
      event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0
    if (!step) return
    event.preventDefault()
    const next = TABS[(at + step + TABS.length) % TABS.length]![0]
    onTab(next)
    requestAnimationFrame(() =>
      list.current?.querySelector<HTMLElement>(`#details-tab-${next}`)?.focus(),
    )
  }
  return (
    <div
      ref={list}
      role="tablist"
      aria-label="Game details"
      className="sh-tabs"
      onKeyDown={onKeyDown}
    >
      {TABS.map(([id, label]) => (
        <button
          key={id}
          id={`details-tab-${id}`}
          type="button"
          role="tab"
          aria-selected={id === tab}
          aria-controls={`details-panel-${id}`}
          tabIndex={id === tab ? 0 : -1}
          className="sh-tab"
          onClick={() => onTab(id)}
        >
          {label}
        </button>
      ))}
    </div>
  )
}

function Overview({
  game,
  facts,
  extras,
  overview,
  rings = false,
}: {
  game: LibraryItem
  facts: GameFacts
  extras: GameExtras | undefined
  overview: GameOverviewData | null | undefined
  rings?: boolean
}) {
  const studio = useIsStudio()
  return (
    <>
      <StoreMatchNote game={game} />
      <OverviewMedia overview={overview} />
      {rings ? <OverviewRings game={game} facts={facts} /> : null}
      {studio ? (
        <SessionTracks gameId={game.id} />
      ) : (
        <SessionsChart gameId={game.id} />
      )}
      <h2 className="sh-section-label">ABOUT</h2>
      {facts.summary ? (
        <>
          <p className="sh-prose">{facts.summary}</p>
          {facts.summarySource ? (
            <p className="sh-source">
              {facts.summarySource === 'you'
                ? 'Written by you'
                : `Info from ${facts.summarySource}`}
            </p>
          ) : null}
        </>
      ) : (
        <p className="sh-prose sh-prose--muted">
          {addedByYou(game)
            ? 'No description'
            : 'No description yet. Refresh metadata to fetch one.'}
        </p>
      )}
      <h2 className="sh-section-label">RECENT NEWS</h2>
      <NewsCard game={game} extras={extras} compact />
    </>
  )
}

/** D45 AU2: achievements (from the provider, as the tab counts them), played and time to beat. */
function OverviewRings({
  game,
  facts,
}: {
  game: LibraryItem
  facts: GameFacts
}) {
  const achievements = useAchievements(game.id)
  // Fewer than two rings with data: no card; the play time is in the meta line above.
  if (ringsToShow(game, facts, achievements.data).length === 0) return null
  return (
    <section className="sh-orbit-card" aria-label="Progress rings">
      <GameRings game={game} facts={facts} achievements={achievements.data} />
    </section>
  )
}
