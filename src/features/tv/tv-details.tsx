import { Icon } from '@/components/icons'
import { useOpenArrival } from './tv-open'
import { ArtFallback, HeroFallback } from '@/components/library/game-art'
import { useEffect, useRef, useState } from 'react'
import { useNavigate, useParams, useSearch } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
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
import { GameRings, Ring } from '@/features/details/progress-rings'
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
import { tvFocus } from './tv-focus'
import { TvHints } from './tv-hints'
import { Bumper } from './tv-library'
import { TvSessions } from './tv-sessions'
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
  const setTab = (next: TvTab) =>
    void navigate({
      to: '/tv/game/$gameId',
      params: { gameId },
      search: next === 'overview' ? {} : { tab: next },
      replace: true,
    })

  useEffect(() => {
    tvFocus.set(game.data ?? null)
  }, [game.data])
  useEffect(() => {
    const onTab = (event: Event) => {
      event.preventDefault()
      const at = TABS.findIndex(([id]) => id === tab)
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
          <p>Press B to go back.</p>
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
      </div>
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
          aurora ? (
            <OrbitAchievements gameId={gameId} added={addedByYou(item)} />
          ) : (
            <Achievements gameId={gameId} added={addedByYou(item)} />
          )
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
        saves.conflict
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
          {saves.conflict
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

type OrbitFilter = 'all' | 'unlocked' | 'locked'

/**
 * AU6: a big ring with filter pills beside the achievements as soft pills in two columns, with
 * rarity, the unlock date and a bar on ones that count up. The pills take focus, so the D-pad
 * walks the list and it scrolls.
 */
function OrbitAchievements({
  gameId,
  added,
}: {
  gameId: string
  added: boolean
}) {
  const achievements = useAchievements(gameId)
  const [filter, setFilter] = useState<OrbitFilter>('all')
  const data = achievements.data
  const items = data?.items ?? []
  if (!data || !items.length)
    return (
      <AchievementsEmpty
        added={added}
        noProvider={data?.providers.length === 0}
      />
    )
  const unlocked = items.filter((item) => item.state === 'unlocked').length
  const counts: Record<OrbitFilter, number> = {
    all: items.length,
    unlocked,
    locked: items.filter((item) => item.state === 'locked').length,
  }
  const shown = items.filter(
    (item) => filter === 'all' || item.state === filter,
  )
  const labels: [OrbitFilter, string][] = [
    ['all', 'All'],
    ['unlocked', 'Unlocked'],
    ['locked', 'Locked'],
  ]
  return (
    <div className="tv-orbit-ach">
      <div className="tv-orbit-ach__ring">
        <Ring
          size="lg"
          spec={{
            key: 'achievements',
            ratio: data.total ? data.unlocked / data.total : 0,
            value: `${data.unlocked} / ${data.total}`,
            label: data.total
              ? `${Math.round((data.unlocked / data.total) * 100)}% unlocked`
              : 'Unlocked',
            note: '',
            tone: 'accent',
            known: true,
          }}
        />
        <div className="tv-orbit-ach__filters" aria-label="Achievement filters">
          {labels.map(([id, label]) => (
            <button
              key={id}
              type="button"
              className="tv-orbit-ach__filter"
              aria-pressed={filter === id}
              onClick={() => setFilter(id)}
            >
              {label} {counts[id]}
            </button>
          ))}
        </div>
      </div>
      <div className="tv-orbit-ach__list">
        <ul className="tv-orbit-ach__items" aria-label="Achievements">
          {shown.map((achievement) => {
            const concealed =
              achievement.hidden && achievement.state !== 'unlocked'
            const target = achievement.progressTarget
            const current = achievement.progressCurrent
            return (
              <li
                key={achievement.id}
                className="tv-orbit-ach__item"
                data-state={achievement.state}
                tabIndex={0}
              >
                <span className="tv-orbit-ach__icon" aria-hidden="true">
                  {achievement.state === 'unlocked'
                    ? '★'
                    : concealed
                      ? '?'
                      : '○'}
                </span>
                <span className="tv-orbit-ach__text">
                  <b>{concealed ? 'Hidden achievement' : achievement.name}</b>
                  <span>
                    {concealed
                      ? 'Keep playing to find out'
                      : (achievement.description ?? '')}
                  </span>
                  {achievement.state === 'unlocked' &&
                  achievement.unlockedAt ? (
                    <span className="tv-orbit-ach__date">
                      {`Unlocked ${new Date(
                        achievement.unlockedAt,
                      ).toLocaleDateString([], {
                        day: 'numeric',
                        month: 'short',
                      })}`}
                    </span>
                  ) : current !== null && target ? (
                    <span className="tv-meter" aria-hidden="true">
                      <span
                        style={{
                          width: `${Math.min(100, (current / target) * 100)}%`,
                        }}
                      />
                    </span>
                  ) : null}
                </span>
                <span className="tv-orbit-ach__rarity">
                  {achievement.globalPercent === null
                    ? ''
                    : `${achievement.globalPercent.toLocaleString(undefined, {
                        maximumFractionDigits: 1,
                      })}%`}
                </span>
              </li>
            )
          })}
        </ul>
        <p className="tv-orbit-ach__count">
          Showing {shown.length} of {items.length}
        </p>
      </div>
    </div>
  )
}

/** D7: an empty tab is a centred card with a round icon, as on the other TV screens. */
function AchievementsEmpty({
  added,
  noProvider,
}: {
  added: boolean
  noProvider: boolean
}) {
  const [title, line] = added
    ? ['No achievements here', 'Games added by you have none to show.']
    : noProvider
      ? [
          'Not available for this store yet',
          'Achievements arrive with a later update.',
        ]
      : [
          'No achievements loaded yet',
          'They appear once the store has shared them.',
        ]
  return (
    <div className="tv-empty tv-empty--panel">
      <span className="tv-empty__icon" aria-hidden="true">
        ★
      </span>
      <h2>{title}</h2>
      <p>{line}</p>
    </div>
  )
}

function Achievements({ gameId, added }: { gameId: string; added: boolean }) {
  const achievements = useAchievements(gameId)
  const items = achievements.data?.items ?? []
  if (!items.length)
    return (
      <AchievementsEmpty
        added={added}
        noProvider={achievements.data?.providers.length === 0}
      />
    )
  return (
    <ul className="tv-list">
      {items.slice(0, 30).map((achievement) => (
        <li key={achievement.id} className="tv-list__item">
          <span aria-hidden="true">
            {achievement.state === 'unlocked' ? '✓' : '○'}
          </span>
          <span className="tv-list__title">{achievement.name}</span>
          <span className="tv-list__meta">
            {achievement.state === 'unlocked' ? 'Unlocked' : 'Locked'}
          </span>
        </li>
      ))}
    </ul>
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
        <li key={item.gid} className="tv-list__item">
          <span aria-hidden="true">✦</span>
          <span className="tv-list__title">{item.title}</span>
          <span className="tv-list__meta">
            Steam news · {ago(item.publishedAt)}
          </span>
        </li>
      ))}
    </ul>
  )
}
