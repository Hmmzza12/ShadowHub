import { Icon } from '@/components/icons'
import { TvLiveBackground } from './tv-live-background'
import { ActionKey } from '@/components/controller/action-key'
import { useOpenArrival } from './tv-open'
import { BeforeChange } from './before-change'
import { playTab, readTab, type TabPicture } from './tv-tab-motion'
import { ArtFallback, HeroFallback } from '@/components/library/game-art'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useNavigate, useParams, useSearch } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useSaveFolderGone } from '@/features/saves/missing-folders'
import { metadataIpc } from '@/lib/metadata-ipc'
import { ago } from '@/features/shell/shell-data'
import {
  addedByYou,
  formatPlaytime,
  storeLabel,
} from '@/components/library/game-text'
import {
  useIsAurora,
  useIsStudio,
} from '@/features/appearance/appearance-context'
import { GameRings } from '@/features/details/progress-rings'
import { ringsToShow } from '@/features/details/progress-rings-data'
import {
  formatBytes,
  gameFacts,
  sentenceCase,
  useAchievements,
  useGame,
  useGameExtras,
  useGameInfo,
  useGameMetadata,
  useSaveSummary,
} from '@/features/details/details-data'
import { PlayAction } from '@/features/details/play-action'
import { CachedArtwork } from '@/features/library/cached-artwork'
import { saveIpc } from '@/lib/save-ipc'
import { FAVORITE_HINT, SEARCH_HINT, openQuickMenu, useArt } from './tv-data'
import { tvProperties } from './tv-properties'
import { tvFocus } from './tv-focus'
import { TvHints } from './tv-hints'
import { Bumper } from './tv-library'
import { TvAchievements } from './tv-achievements'
import { TvSessions } from './tv-sessions'
import { TvStoreMatch } from './tv-store-match'
import { SquareArt } from '@/features/artwork/square-art'
import './tv.css'

export type TvTab = 'overview' | 'achievements' | 'saves' | 'news'
const TABS: [TvTab, string][] = [
  ['overview', 'Overview'],
  ['achievements', 'Achievements'],
  ['saves', 'Saves'],
  ['news', 'News'],
]

/** TV details (NTvDetails): hero, actions and four cards; LB/RB switch tabs. */
export function TvDetails() {
  const { gameId } = useParams({ strict: false }) as { gameId: string }
  const search = useSearch({ strict: false }) as { tab?: TvTab }
  const navigate = useNavigate()
  const aurora = useIsAurora()
  const studio = useIsStudio()
  const game = useGame(gameId)
  const achievements = useAchievements(gameId)
  const metadata = useGameMetadata(gameId)
  const extras = useGameExtras(gameId)
  const info = useGameInfo(gameId)
  const facts = gameFacts(metadata.data, info.data)
  const hero = useArt(gameId, 'hero')
  const logo = useArt(gameId, 'logo')
  const queryClient = useQueryClient()
  const page = useRef<HTMLElement>(null)
  // D57: the second half of "open a game" (the first half runs on the card that was pressed).
  useOpenArrival(gameId, page, !!game.data)
  const favorite =
    metadata.data?.collection?.favorite ?? game.data?.favorite ?? false
  const toggleFavorite = useMutation({
    mutationFn: () =>
      metadataIpc.collection(
        {
          gameId,
          favorite: !favorite,
          status: metadata.data?.collection?.status ?? null,
          hidden: metadata.data?.collection?.hidden ?? false,
          updatedAt: metadata.data?.collection?.updatedAt ?? 0,
        },
        metadata.data?.revision ?? 0,
      ),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ['metadata'] })
      void queryClient.invalidateQueries({ queryKey: ['library'] })
    },
  })
  const tab = TABS.some(([id]) => id === search.tab) ? search.tab! : 'overview'
  // The tab asked for last: a quick press goes on from it, not from the one still on the screen.
  const wanted = useRef(tab)
  const setTab = (next: TvTab) => {
    wanted.current = next
    void navigate({
      to: '/tv/game/$gameId',
      params: { gameId },
      search: next === 'overview' ? {} : { tab: next },
      replace: true,
    })
  }
  const was = useRef<TabPicture | null>(null)
  const shown = useRef(tab)
  useLayoutEffect(() => {
    wanted.current = tab
    const at = (id: TvTab) => TABS.findIndex(([one]) => one === id)
    const step = at(tab) - at(shown.current)
    shown.current = tab
    if (step) playTab(page.current, was.current, step > 0 ? 1 : -1)
    was.current = null
  }, [tab])

  useEffect(() => {
    tvFocus.set(game.data ?? null)
  }, [game.data])
  useEffect(() => {
    const onTab = (event: Event) => {
      event.preventDefault()
      const at = TABS.findIndex(([id]) => id === wanted.current)
      const step = (event as CustomEvent<1 | -1>).detail
      setTab(TABS[(at + step + TABS.length) % TABS.length]![0])
    }
    window.addEventListener('tv-tab', onTab)
    return () => window.removeEventListener('tv-tab', onTab)
  })

  if (game.isPending)
    return <section className="tv-screen tv-details" aria-busy="true" />
  if (!game.data)
    return (
      <section className="tv-screen tv-details">
        <div className="tv-empty" data-focus-default tabIndex={0}>
          <h1>This game isn’t in your library</h1>
          <p>
            Press <ActionKey action="back" /> to go back.
          </p>
        </div>
      </section>
    )
  const item = game.data
  const meta = [
    storeLabel(item),
    facts.genres[0] ?? null,
    item.playedMs ? `${formatPlaytime(item.playedMs)} played` : null,
  ].filter(Boolean)
  // STV3: "42 h · 18/43 · 31 h to beat", each part only when there is one.
  const main = facts.completion?.mainMinutes
  const albumMeta = [
    item.playedMs ? formatPlaytime(item.playedMs) : null,
    achievements.data && achievements.data.total > 0
      ? `${achievements.data.unlocked}/${achievements.data.total}`
      : null,
    main && (item.playedMs ?? 0) < main * 60_000
      ? `${formatPlaytime(main * 60_000 - (item.playedMs ?? 0))} to beat`
      : null,
  ].filter(Boolean)
  // D45 AU5: GENRE · STORE · YEAR above the title in Aurora (STORE · GENRE · YEAR in Studio).
  const eyebrow = [
    facts.genres[0] ?? null,
    storeLabel(item),
    facts.releaseDate ? String(facts.releaseDate.getFullYear()) : null,
  ]
    .filter((part): part is string => !!part)
    .map((part) => part.toUpperCase())
  const albumEyebrow = [
    storeLabel(item),
    facts.genres[0] ?? null,
    facts.releaseDate ? String(facts.releaseDate.getFullYear()) : null,
  ]
    .filter((part): part is string => !!part)
    .map((part) => part.toUpperCase())
  return (
    <section
      ref={page}
      className={
        aurora
          ? 'tv-screen tv-details tv-details--orbit'
          : studio
            ? 'tv-screen tv-details tv-details--album'
            : 'tv-screen tv-details'
      }
      data-tab={tab}
      aria-labelledby="tv-details-title"
    >
      <div className="tv-backdrop" aria-hidden="true">
        {hero ? (
          <CachedArtwork id={hero} alt="" className="tv-backdrop__image" />
        ) : (
          <HeroFallback title={item.title} />
        )}
        {/* Studio's page is an album: its background is only a tint. */}
        {studio ? null : (
          <LiveOnOverview on={tab === 'overview'} gameId={gameId} />
        )}
        <div className="tv-details__shade" />
      </div>
      <BeforeChange
        value={tab}
        read={() => {
          was.current = readTab(page.current)
        }}
      />
      {aurora &&
      tab === 'overview' &&
      ringsToShow(item, facts, achievements.data).length > 0 ? (
        <div className="tv-orbit__rings">
          <GameRings
            game={item}
            facts={facts}
            achievements={achievements.data}
            size="sm"
          />
        </div>
      ) : null}
      <div className="tv-details__hero">
        {studio ? (
          <div className="tv-album__art" aria-hidden="true">
            <SquareArt
              gameId={item.id}
              className="tv-cover__image"
              fallback={
                <CachedArtwork
                  id={item.coverId}
                  alt=""
                  className="tv-cover__image"
                  fallback={
                    <ArtFallback
                      title={item.title}
                      heroId={item.heroId}
                      logoId={item.logoId}
                    />
                  }
                />
              }
            />
          </div>
        ) : null}
        {studio && albumEyebrow.length ? (
          <p className="tv-album__eyebrow">{albumEyebrow.join(' · ')}</p>
        ) : null}
        {aurora && eyebrow.length ? (
          <p className="tv-orbit__eyebrow">{eyebrow.join(' · ')}</p>
        ) : null}
        <h1
          id="tv-details-title"
          className="tv-hero-title tv-hero-title--details"
        >
          {logo ? (
            <CachedArtwork
              id={logo}
              alt={item.title}
              className="tv-hero-logo"
              fallback={<>{item.title}</>}
            />
          ) : (
            item.title
          )}
        </h1>
        <div className="tv-hero-meta">
          {studio && albumMeta.length
            ? albumMeta.join(' · ')
            : meta.join(' · ')}
          {extras.data?.reviews ? (
            <span className="tv-review">
              {sentenceCase(extras.data.reviews.description)} ·{' '}
              {extras.data.reviews.percent}%
            </span>
          ) : null}
        </div>
        {facts.summary && !aurora ? (
          <p className="tv-details__summary">{facts.summary}</p>
        ) : null}
        <div className="tv-hero-actions">
          <PlayAction game={item} size="hero" />
          <button
            type="button"
            className="tv-button"
            onClick={() => setTab('saves')}
          >
            Saves
          </button>
          <TvStoreMatch gameId={gameId} />
          <button
            type="button"
            className="tv-button"
            data-action="favorite"
            aria-pressed={favorite}
            disabled={!metadata.data}
            onClick={() => toggleFavorite.mutate()}
          >
            {favorite ? '★ Favorite' : '☆ Favorite'}
          </button>
          <button
            type="button"
            className="tv-button"
            onClick={() => tvProperties.open(item)}
          >
            Properties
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
      <div className="tv-details__tabs" role="tablist" aria-label="Details">
        {aurora ? <Bumper side="left" /> : null}
        {TABS.map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            tabIndex={-1}
            aria-selected={id === tab}
            className="tv-details__tab"
            onClick={() => setTab(id)}
          >
            {studio && id === 'overview' ? 'Sessions' : label}
          </button>
        ))}
        {aurora ? <Bumper side="right" /> : null}
      </div>
      <div
        className="tv-details__panel"
        role="tabpanel"
        aria-label={
          studio && tab === 'overview'
            ? 'Sessions'
            : TABS.find(([id]) => id === tab)![1]
        }
      >
        {tab === 'overview' ? (
          studio ? (
            <TvSessions gameId={gameId} />
          ) : aurora ? (
            <OrbitOverview
              gameId={gameId}
              summary={facts.summary}
              added={addedByYou(item)}
              news={extras.data?.news ?? []}
              steam={extras.data?.steam ?? false}
            />
          ) : (
            <Overview gameId={gameId} facts={facts} item={item} />
          )
        ) : tab === 'achievements' ? (
          <TvAchievements gameId={gameId} store={storeLabel(item)} />
        ) : tab === 'saves' ? (
          <Saves gameId={gameId} />
        ) : (
          <News
            news={extras.data?.news ?? []}
            steam={extras.data?.steam ?? false}
          />
        )}
      </div>
      <TvHints
        hints={[
          { action: 'confirm', label: 'Select' },
          FAVORITE_HINT,
          SEARCH_HINT,
          { action: 'back', label: 'Back' },
          { action: 'menu', label: 'Menu' },
          {
            action: 'previous',
            label: studio
              ? 'Sessions · Achievements · Saves · News'
              : 'Overview · Achievements · Saves · News',
            buttons: ['leftBumper', 'rightBumper'],
          },
        ]}
      />
    </section>
  )
}

/** The trailer behind the Overview. On another tab it fades away with the picture's lower part, and then stops. */
function LiveOnOverview({ on, gameId }: { on: boolean; gameId: string }) {
  const [kept, setKept] = useState(on)
  if (on && !kept) setKept(true)
  useEffect(() => {
    if (on) return
    const timer = setTimeout(() => setKept(false), 220)
    return () => clearTimeout(timer)
  }, [on])
  return kept ? (
    <div className="tv-details__live" data-off={!on || undefined}>
      <TvLiveBackground gameId={gameId} />
    </div>
  ) : null
}

/** One stat card (label, value, and a meter or a line). */
export function TvStatCard({
  label,
  value,
  line,
  ratio,
}: {
  label: string
  value: string
  line?: string
  ratio?: number
}) {
  return (
    <div className="tv-card">
      <div className="tv-card__label">{label}</div>
      <div className="tv-card__value">{value}</div>
      {ratio !== undefined ? (
        <div className="tv-meter" aria-hidden="true">
          <span style={{ width: `${Math.min(100, ratio * 100)}%` }} />
        </div>
      ) : line ? (
        <div className="tv-card__line">{line}</div>
      ) : null}
    </div>
  )
}

function Overview({
  gameId,
  facts,
  item,
}: {
  gameId: string
  facts: ReturnType<typeof gameFacts>
  item: { playedMs?: number; lastPlayedAt?: number | null }
}) {
  const achievements = useAchievements(gameId)
  const saves = useSaveSummary(gameId)
  const gone = useSaveFolderGone(gameId)
  const main = facts.completion?.mainMinutes
  const cards = [
    achievements.data && achievements.data.total > 0 ? (
      <TvStatCard
        key="a"
        label="ACHIEVEMENTS"
        value={`${achievements.data.unlocked} / ${achievements.data.total}`}
        ratio={achievements.data.unlocked / achievements.data.total}
      />
    ) : null,
    main ? (
      <TvStatCard
        key="m"
        label="MAIN STORY"
        value={`${formatPlaytime(item.playedMs ?? 0)} of ${formatPlaytime(main * 60_000)}`}
        ratio={(item.playedMs ?? 0) / (main * 60_000)}
      />
    ) : null,
    <TvStatCard
      key="s"
      label="SAVES"
      value={
        saves.snapshotCount
          ? `${saves.snapshotCount} ${saves.snapshotCount === 1 ? 'snapshot' : 'snapshots'}`
          : 'Not backed up yet'
      }
      line={
        gone
          ? 'Save folder missing'
          : saves.conflict
            ? 'Save conflict'
            : saves.lastSyncAt
              ? 'Cloud synced'
              : saves.lastBackupAt
                ? `Backed up ${ago(saves.lastBackupAt)}`
                : undefined
      }
    />,
    <TvStatCard
      key="l"
      label="LAST PLAYED"
      value={item.lastPlayedAt ? ago(item.lastPlayedAt) : 'Never'}
    />,
  ].filter(Boolean)
  return <div className="tv-cards">{cards}</div>
}

/** AU5: About, the saves and the latest news as soft cards (the rings sit by the title). */
function OrbitOverview({
  gameId,
  summary,
  added,
  news,
  steam,
}: {
  gameId: string
  summary: string | null
  added: boolean
  news: { gid: string; title: string; publishedAt: number }[]
  steam: boolean
}) {
  const saves = useSaveSummary(gameId)
  const gone = useSaveFolderGone(gameId)
  const latest = news[0]
  return (
    <div className="tv-cards tv-orbit__cards">
      <div className="tv-card tv-orbit__about">
        <div className="tv-card__label">ABOUT</div>
        <p className="tv-orbit__prose">
          {summary ?? (added ? 'No description' : 'No description yet.')}
        </p>
      </div>
      <div className="tv-card">
        <div className="tv-card__label">SAVES</div>
        <div className="tv-card__value">
          {gone
            ? 'Save folder missing'
            : saves.conflict
              ? 'Save conflict'
              : saves.lastSyncAt
                ? 'Cloud synced'
                : saves.lastBackupAt
                  ? 'Backed up'
                  : 'Not backed up yet'}
        </div>
        {saves.snapshotCount ? (
          <div className="tv-card__line">
            {[
              saves.lastSyncAt
                ? ago(saves.lastSyncAt)
                : saves.lastBackupAt
                  ? ago(saves.lastBackupAt)
                  : null,
              `${saves.snapshotCount} ${saves.snapshotCount === 1 ? 'snapshot' : 'snapshots'}`,
              formatBytes(saves.bytes),
            ]
              .filter(Boolean)
              .join(' · ')}
          </div>
        ) : null}
      </div>
      <div className="tv-card">
        <div className="tv-card__label">
          {latest ? 'LATEST NEWS · STEAM' : 'LATEST NEWS'}
        </div>
        <div className="tv-card__value tv-orbit__news">
          {latest
            ? latest.title
            : steam
              ? 'No news yet'
              : 'Not available for this store yet'}
        </div>
        {latest ? (
          <div className="tv-card__line">{ago(latest.publishedAt)}</div>
        ) : null}
      </div>
    </div>
  )
}

function Saves({ gameId }: { gameId: string }) {
  const view = useQuery({
    queryKey: ['saves', 'view', gameId],
    queryFn: () => saveIpc.view(gameId),
    retry: false,
  })
  const snapshots = (view.data?.profiles ?? [])
    .flatMap((profile) => profile.history)
    .filter((snapshot) => snapshot.state === 'available')
    .sort((a, b) => b.createdAt - a.createdAt)
  if (!snapshots.length)
    return (
      <div className="tv-list-empty">
        No backups yet. Set them up on the desktop under Saves.
      </div>
    )
  return (
    <ul className="tv-list">
      {snapshots.slice(0, 12).map((snapshot) => (
        <li key={snapshot.id} className="tv-list__item">
          <Icon name={snapshot.pinned ? 'star' : 'restore'} size={24} />
          <span className="tv-list__title">
            {new Date(snapshot.createdAt).toLocaleString([], {
              weekday: 'short',
              hour: '2-digit',
              minute: '2-digit',
            })}
          </span>
          <span className="tv-list__meta">
            {snapshot.reason === 'post_session'
              ? 'After playing · automatic'
              : snapshot.reason === 'pre_restore'
                ? 'Safety copy before a restore'
                : 'Backed up'}
          </span>
        </li>
      ))}
    </ul>
  )
}

function News({
  news,
  steam,
}: {
  news: { gid: string; title: string; publishedAt: number }[]
  steam: boolean
}) {
  if (!news.length)
    return (
      <div className="tv-list-empty">
        {steam ? 'No news yet.' : 'News isn’t available for this store yet.'}
      </div>
    )
  return (
    <ul className="tv-list">
      {news.slice(0, 8).map((item) => (
        <li key={item.gid} className="tv-list__item tv-news__item">
          <span aria-hidden="true">✦</span>
          <span className="tv-list__title">{item.title}</span>
          <span className="tv-list__meta tv-news__meta">
            Steam news · {ago(item.publishedAt)}
          </span>
        </li>
      ))}
    </ul>
  )
}
