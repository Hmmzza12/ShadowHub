import { useQuery } from '@tanstack/react-query'
import { CachedArtwork } from '@/features/library/cached-artwork'
import {
  progressIpc,
  scoreText,
  type Progress,
  type ShelfGame,
} from '@/lib/progress-ipc'
import { SettingsSection } from '@/features/settings/settings-controls'
import { hoursText } from '@/lib/stats-ipc'

const HOW: Record<NonNullable<Progress['beatenAs']>, string> = {
  story: 'Story',
  story_sides: 'Story + sides',
  full: '100%',
  unknown: 'Beaten',
}

/** "Beaten 12 Dec · Story · rated 9": only what is known. */
function beatenLine(game: ShelfGame) {
  const how = game.beatenAs && game.beatenAs !== 'unknown'
  return [
    game.beatenAt
      ? `Beaten ${new Date(game.beatenAt).toLocaleDateString(undefined, {
          day: 'numeric',
          month: 'short',
          year: 'numeric',
        })}`
      : 'Beaten',
    how ? HOW[game.beatenAs!] : '',
    game.rating !== null ? `rated ${scoreText(game.rating)}` : '',
  ]
    .filter(Boolean)
    .join(' · ')
}

function Cover({ game }: { game: ShelfGame }) {
  return (
    <li className="sh-shelf__game" title={game.title}>
      <span className="sh-shelf__cover">
        <CachedArtwork id={game.coverId} alt="" fallback={null} />
        {game.rating !== null ? (
          <b className="sh-shelf__score">{scoreText(game.rating)}</b>
        ) : null}
      </span>
      <span className="sh-shelf__title">{game.title}</span>
    </li>
  )
}

/**
 * Design 03: what you have beaten and how you rated it. The numbers (Beaten, 100%, average score, hours played) and
 * three shelves: Top rated, Recently beaten (with how it was beaten) and Want to play. A shelf with nothing on it is
 * not drawn.
 */
export function ProfileRatings({ hoursMs }: { hoursMs: number }) {
  const shelves = useQuery({
    queryKey: ['profile', 'shelves'],
    queryFn: progressIpc.shelves,
    retry: false,
  })
  const data = shelves.data
  if (!data) return null
  return (
    <SettingsSection title="Beaten and rated" plain>
      <dl className="sh-ratings__stats">
        <div>
          <dt>Beaten</dt>
          <dd>{data.beaten.toLocaleString()}</dd>
        </div>
        <div>
          <dt>Completed 100%</dt>
          <dd>{data.hundred.toLocaleString()}</dd>
        </div>
        <div>
          <dt>Average rating</dt>
          <dd>
            {data.averageRating === null
              ? '–'
              : (Math.round(data.averageRating * 5) / 10).toString()}
          </dd>
        </div>
        <div>
          <dt>Played</dt>
          <dd>{hoursText(hoursMs)}</dd>
        </div>
      </dl>
      {data.topRated.length ? (
        <section className="sh-shelf" aria-label="Top rated">
          <h3>
            Top rated <span>Sorted by your score</span>
          </h3>
          <ul>
            {data.topRated.map((game) => (
              <Cover key={game.gameId} game={game} />
            ))}
          </ul>
        </section>
      ) : null}
      {data.recentlyBeaten.length ? (
        <section className="sh-shelf" aria-label="Recently beaten">
          <h3>Recently beaten</h3>
          <ul className="sh-shelf__list">
            {data.recentlyBeaten.slice(0, 6).map((game) => (
              <li key={game.gameId}>
                <span className="sh-shelf__thumb">
                  <CachedArtwork id={game.coverId} alt="" fallback={null} />
                </span>
                <span className="sh-shelf__text">
                  <b>{game.title}</b>
                  <span>{beatenLine(game)}</span>
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {data.wantToPlay.length ? (
        <section className="sh-shelf" aria-label="Want to play">
          <h3>
            Want to play{' '}
            <span>
              {data.wantToPlayTotal}{' '}
              {data.wantToPlayTotal === 1 ? 'game' : 'games'}
            </span>
          </h3>
          <ul>
            {data.wantToPlay.map((game) => (
              <Cover key={game.gameId} game={game} />
            ))}
          </ul>
        </section>
      ) : null}
      {data.topRated.length +
        data.recentlyBeaten.length +
        data.wantToPlay.length ===
      0 ? (
        <p className="sh-profile-count">
          Rate a game from its page (Rate) and it shows up here.
        </p>
      ) : null}
    </SettingsSection>
  )
}
