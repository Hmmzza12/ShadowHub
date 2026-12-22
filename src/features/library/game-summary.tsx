import { HeroFallback } from '@/components/library/game-art'
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { Button } from '@/components/feedback/button'
import {
  formatPlaytime,
  isInstalled,
  storeLabel,
} from '@/components/library/game-text'
import { FavoriteButton, MoreMenu } from '@/features/details/details-actions'
import { InformationCard, SavesCard } from '@/features/details/details-cards'
import { gameFacts, useGameMetadata } from '@/features/details/details-data'
import { PlayAction } from '@/features/details/play-action'
import { GameRings } from '@/features/details/progress-rings'
import { ringsToShow } from '@/features/details/progress-rings-data'
import { useIsAurora } from '@/features/appearance/appearance-context'
import { ago } from '@/features/shell/shell-data'
import { libraryIpc, type LibraryItem } from '@/lib/ipc'
import { CachedArtwork } from './cached-artwork'
import { GameName } from './game-name'
import '@/components/library/library.css'
import '@/features/details/details.css'

/**
 * The detail pane for the selected game (N-DesktopLibrary): art, title and chips, Play, ★ and ···,
 * play time, last played and achievements, the saves card, about and information. "Open details"
 * goes to the full page with its tabs.
 */
export function GameSummary({ game }: { game: LibraryItem }) {
  const navigate = useNavigate()
  const aurora = useIsAurora()
  const metadata = useGameMetadata(game.id)
  const revision = useQuery({
    queryKey: ['library', 'revision'],
    queryFn: libraryIpc.revision,
    retry: false,
  })
  const facts = gameFacts(metadata.data)
  const store = storeLabel(game)
  const art = facts.heroId ?? facts.coverId ?? game.coverId
  const openDetails = () =>
    void navigate({ to: '/game/$gameId', params: { gameId: game.id } })
  const stats: [string, string][] = [
    ['PLAY TIME', game.playedMs ? formatPlaytime(game.playedMs) : 'Not yet'],
    ['LAST PLAYED', game.lastPlayedAt ? ago(game.lastPlayedAt) : 'Never'],
  ]
  if ((game.achievementTotal ?? 0) > 0)
    stats.push([
      'ACHIEVEMENTS',
      `${game.achievementUnlocked ?? 0} / ${game.achievementTotal}`,
    ])

  return (
    <div className="sh-summary">
      <div className="sh-summary__hero" aria-hidden="true" data-play-art>
        {art ? (
          <CachedArtwork
            id={art}
            alt=""
            className="sh-hero__image"
            fallback={<HeroFallback title={game.title} />}
          />
        ) : (
          <HeroFallback title={game.title} />
        )}
      </div>
      <div className="sh-summary__body">
        <h2 className="sh-summary__title">
          <GameName
            title={game.title}
            logoId={metadata.data ? facts.logoId : game.logoId}
            keepPlace
          />
        </h2>
        <div className="sh-summary__chips">
          {store ? <span className="sh-chip">{store}</span> : null}
          <span className="sh-chip">
            {isInstalled(game) ? 'Installed' : 'Not installed'}
          </span>
        </div>
        <div className="sh-summary__actions">
          <PlayAction game={game} />
          <FavoriteButton game={game} details={metadata.data} size="pane" />
          <MoreMenu
            game={game}
            details={metadata.data}
            revision={revision.data ?? 0}
            size="pane"
          />
        </div>
        {aurora ? (
          // D45 AU1: the peek card shows achievements and play time as rings.
          <>
            <GameRings
              game={game}
              facts={facts}
              only={['achievements', 'played']}
              size="sm"
            />
            {ringsToShow(game, facts, undefined, ['achievements', 'played'])
              .length === 0 ? (
              // Fewer than two rings with data: the play time moves into a plain line.
              <div className="sh-orbit-fact">
                <span className="sh-section-label">PLAY TIME</span>
                <b>
                  {game.playedMs ? formatPlaytime(game.playedMs) : 'Not yet'}
                </b>
              </div>
            ) : null}
            <div className="sh-orbit-fact">
              <span className="sh-section-label">LAST PLAYED</span>
              <b>{game.lastPlayedAt ? ago(game.lastPlayedAt) : 'Never'}</b>
            </div>
          </>
        ) : (
          <dl className="sh-stats">
            {stats.map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
        )}
        <SavesCard game={game} compact />
        {facts.summary ? (
          <section aria-labelledby={`about-${game.id}`}>
            <h3 className="sh-section-label" id={`about-${game.id}`}>
              ABOUT
            </h3>
            <p className="sh-prose sh-prose--clamped">{facts.summary}</p>
          </section>
        ) : null}
        <InformationCard game={game} facts={facts} />
        <Button variant="ghost" onClick={openDetails}>
          Open details
        </Button>
      </div>
    </div>
  )
}
