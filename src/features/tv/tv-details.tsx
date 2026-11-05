import { useEffect } from 'react'
import { useNavigate, useParams, useSearch } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { metadataIpc } from '@/lib/metadata-ipc'
import { ago } from '@/features/shell/shell-data'
import { formatPlaytime, storeLabel } from '@/components/library/game-text'
import {
  gameFacts,
  sentenceCase,
  useAchievements,
  useGame,
  useGameExtras,
  useGameMetadata,
  useSaveSummary,
} from '@/features/details/details-data'
import { PlayAction } from '@/features/details/play-action'
import { CachedArtwork } from '@/features/library/cached-artwork'
import { saveIpc } from '@/lib/save-ipc'
import {
  FAVORITE_HINT,
  SEARCH_HINT,
  openQuickMenu,
  useArt,
  useClock,
  useSavesBadge,
} from './tv-data'
import { tvFocus } from './tv-focus'
import { TvHints } from './tv-hints'
import { PadKey } from '@/components/controller/pad-key'
import { useController } from '@/features/controller/controller-context'
import { padModel } from '@/features/controller/pad-info'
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
  const game = useGame(gameId)
  const metadata = useGameMetadata(gameId)
  const extras = useGameExtras(gameId)
  const facts = gameFacts(metadata.data)
  const hero = useArt(gameId, 'hero')
  const logo = useArt(gameId, 'logo')
  const clock = useClock()
  const badge = useSavesBadge()
  const { pads, active } = useController()
  const model = padModel(pads.find((pad) => pad.index === active))
  const queryClient = useQueryClient()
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
  return (
    <section
      className="tv-screen tv-details"
      aria-labelledby="tv-details-title"
    >
      <div className="tv-backdrop" aria-hidden="true">
        {hero ? (
          <CachedArtwork id={hero} alt="" className="tv-backdrop__image" />
        ) : null}
      </div>
      <div className="tv-details__top">
        <span className="tv-details__back">
          <PadKey model={model} button="east" />
          Back
        </span>
        <span className="tv-details__status">
          <span
            className={
              badge === 'Saves safe' ? 'tv-badge' : 'tv-badge tv-badge--problem'
            }
          >
            <span className="tv-badge__dot" aria-hidden="true" />
            {badge}
          </span>
          {clock}
        </span>
      </div>
      <div className="tv-details__hero">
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
          {meta.join(' · ')}
          {extras.data?.reviews ? (
            <span className="tv-review">
              {sentenceCase(extras.data.reviews.description)} ·{' '}
              {extras.data.reviews.percent}%
            </span>
          ) : null}
        </div>
        {facts.summary ? (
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
            {label}
          </button>
        ))}
      </div>
      <div
        className="tv-details__panel"
        role="tabpanel"
        aria-label={TABS.find(([id]) => id === tab)![1]}
      >
        {tab === 'overview' ? (
          <Overview gameId={gameId} facts={facts} item={item} />
        ) : tab === 'achievements' ? (
          <Achievements gameId={gameId} />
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
            label: 'Overview · Achievements · Saves · News',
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

function Achievements({ gameId }: { gameId: string }) {
  const achievements = useAchievements(gameId)
  const items = achievements.data?.items ?? []
  if (!items.length)
    return (
      <div className="tv-list-empty">
        {achievements.data?.providers.length === 0
          ? 'Not available for this store yet.'
          : 'No achievements loaded yet.'}
      </div>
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
          <span aria-hidden="true">{snapshot.pinned ? '★' : '⟲'}</span>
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
