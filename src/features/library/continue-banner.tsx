import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { Button } from '@/components/feedback/button'
import { formatPlaytime } from '@/components/library/game-text'
import { LandscapeArt } from '@/components/library/landscape-art'
import { PlayAction } from '@/features/details/play-action'
import { ago } from '@/features/shell/shell-data'
import { libraryIpc } from '@/lib/ipc'

/**
 * D45 AU1: Aurora's "Continue playing" banner above the library grid: the last game played, with
 * the same Play as its page and a way into its details. Nothing shows until a game was played.
 */
export function ContinueBanner() {
  const navigate = useNavigate()
  // The same query as the sidebar's CONTINUE card.
  const last = useQuery({
    queryKey: ['library', 'continue'],
    queryFn: () =>
      libraryIpc.page(0, 1, 'recent', '', {
        sort: 'recent',
        installedOnly: false,
      }),
    retry: false,
  })
  const game = last.data?.items[0]
  if (!game?.lastPlayedAt) return null
  const meta = [
    game.playedMs ? `${formatPlaytime(game.playedMs)} played` : null,
    `last played ${ago(game.lastPlayedAt)}`,
  ].filter(Boolean)
  return (
    <section
      className="sh-continue-banner"
      aria-labelledby="continue-banner-title"
    >
      <LandscapeArt
        gameId={game.id}
        coverId={game.coverId}
        title={game.title}
        className="sh-continue-banner__art"
      />
      <div className="sh-continue-banner__body">
        <p className="sh-continue-banner__k">CONTINUE PLAYING</p>
        <h2 id="continue-banner-title" className="sh-continue-banner__title">
          {game.title}
        </h2>
        <p className="sh-continue-banner__meta">{meta.join(' · ')}</p>
        <div className="sh-continue-banner__actions">
          <PlayAction game={game} />
          <Button
            variant="secondary"
            onClick={() =>
              void navigate({
                to: '/game/$gameId',
                params: { gameId: game.id },
              })
            }
          >
            Details
          </Button>
        </div>
      </div>
    </section>
  )
}
