import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { AchievementIcon } from '@/features/library/achievement-icon'
import { rateSheet } from '@/features/rating/rate-store'
import { ago } from '@/features/shell/shell-data'
import type { LibraryItem } from '@/lib/ipc'
import type { GameOverview } from '@/lib/overview-ipc'
import { progressIpc, scoreText, type Progress } from '@/lib/progress-ipc'
import { useAchievements, useGameMetadata } from './details-data'
import './overview.css'

const HOW: Record<NonNullable<Progress['beatenAs']>, string> = {
  story: 'Story',
  story_sides: 'Story + sides',
  full: '100%',
  unknown: 'Beaten',
}
const SUBS = [
  ['ratingStory', 'Story'],
  ['ratingGameplay', 'Gameplay'],
  ['ratingLevelDesign', 'Level design'],
  ['ratingSideQuests', 'Side quests'],
] as const

/** Your progress (design 01): the status and what you rated the game, with the four sub-scores you gave. */
export function YourProgressCard({ game }: { game: LibraryItem }) {
  const progress = useQuery({
    queryKey: ['progress', game.id],
    queryFn: () => progressIpc.get(game.id),
    retry: false,
  })
  const metadata = useGameMetadata(game.id)
  const data = progress.data
  const status = data?.dropped
    ? 'Dropped'
    : metadata.data?.collection?.status === 'completed'
      ? `Beaten · ${HOW[data?.beatenAs ?? 'unknown']}`
      : metadata.data?.collection?.status === 'playing'
        ? 'Playing'
        : metadata.data?.collection?.status === 'backlog'
          ? 'Want to play'
          : null
  const subs = SUBS.filter(([key]) => data?.[key] != null)
  return (
    <section className="sh-card" aria-label="Your progress">
      <div className="sh-card__head">
        <span className="sh-card__label">YOUR PROGRESS</span>
        {status ? <span className="sh-ov__status">{status}</span> : null}
      </div>
      {data?.rating != null ? (
        <>
          <div className="sh-ov__rating">
            <b>{scoreText(data.rating)}</b>
            <span>/ 10</span>
            <span className="sh-ov__rated">
              Your rating
              {data.ratedAt ? <small>Rated {ago(data.ratedAt)}</small> : null}
            </span>
            <button
              type="button"
              className="sh-ov__btn"
              onClick={() => rateSheet.open(game)}
            >
              Edit
            </button>
          </div>
          {subs.length ? (
            <dl className="sh-ov__subs">
              {subs.map(([key, label]) => (
                <div key={key}>
                  <dt>{label}</dt>
                  <dd>{scoreText(data[key])}</dd>
                </div>
              ))}
            </dl>
          ) : null}
        </>
      ) : (
        <div className="sh-ov__rating">
          <span className="sh-ov__rated">
            Not rated yet
            <small>Say what you thought and how far you got.</small>
          </span>
          <button
            type="button"
            className="sh-ov__btn"
            onClick={() => rateSheet.open(game)}
          >
            Rate
          </button>
        </div>
      )}
    </section>
  )
}

/**
 * Achievements (design 01): how many are unlocked, a bar that fills to that share, the last four you unlocked and the
 * rarest one you have. Nothing is drawn for a game with no achievements.
 */
export function AchievementsCard({ game }: { game: LibraryItem }) {
  const navigate = useNavigate()
  const achievements = useAchievements(game.id)
  const data = achievements.data
  if (!data || data.total === 0) return null
  const unlocked = data.items
    .filter((item) => item.state === 'unlocked')
    .sort((a, b) => (b.unlockedAt ?? 0) - (a.unlockedAt ?? 0))
  const last = unlocked.slice(0, 4)
  const rarest = unlocked
    .filter((item) => item.globalPercent !== null)
    .sort((a, b) => (a.globalPercent ?? 100) - (b.globalPercent ?? 100))[0]
  const percent = Math.round((data.unlocked / data.total) * 100)
  return (
    <section className="sh-card" aria-label="Achievements">
      <div className="sh-card__head">
        <span className="sh-card__label">ACHIEVEMENTS</span>
        <button
          type="button"
          className="sh-ov__link"
          onClick={() =>
            void navigate({
              to: '/game/$gameId',
              params: { gameId: game.id },
              search: { tab: 'achievements' },
              replace: true,
            })
          }
        >
          See all ›
        </button>
      </div>
      <div className="sh-ov__nums">
        <b>{data.unlocked}</b>
        <span>/ {data.total} unlocked</span>
        <span className="sh-ov__pct">{percent}%</span>
      </div>
      <div
        className="sh-ov__bar"
        role="meter"
        aria-label="Achievements unlocked"
        aria-valuemin={0}
        aria-valuemax={data.total}
        aria-valuenow={data.unlocked}
      >
        <i style={{ width: `${percent}%` }} />
      </div>
      {last.length ? (
        <div className="sh-ov__badges">
          {last.map((item) => (
            <span
              key={item.id}
              className="sh-ov__badge"
              data-rare={(item.globalPercent ?? 100) <= 10 || undefined}
              title={item.name}
            >
              <AchievementIcon
                path={item.iconPath}
                alt={item.name}
                className="sh-ov__badge-icon"
              />
            </span>
          ))}
          {unlocked.length > last.length ? (
            <span className="sh-ov__badge sh-ov__badge--more">
              +{unlocked.length - last.length}
            </span>
          ) : null}
        </div>
      ) : null}
      {rarest ? (
        <p className="sh-ov__rare">
          Rarest: <b>{rarest.name}</b> · {rarest.globalPercent}% of players
        </p>
      ) : null}
    </section>
  )
}

/** System requirements (design 01): Minimum and Recommended, as the store lists them. */
export function RequirementsCard({
  overview,
}: {
  overview: GameOverview | null | undefined
}) {
  const [kind, setKind] = useState<'minimum' | 'recommended'>('minimum')
  const minimum = overview?.requirements.minimum ?? []
  const recommended = overview?.requirements.recommended ?? []
  if (minimum.length === 0 && recommended.length === 0) return null
  const shown =
    kind === 'recommended' && recommended.length ? recommended : minimum
  const both = minimum.length > 0 && recommended.length > 0
  return (
    <section className="sh-card" aria-label="System requirements">
      <div className="sh-card__head">
        <span className="sh-card__label">SYSTEM REQUIREMENTS</span>
        {both ? (
          <div className="sh-ov__seg" role="group" aria-label="Which">
            {(['minimum', 'recommended'] as const).map((id) => (
              <button
                key={id}
                type="button"
                aria-pressed={kind === id}
                onClick={() => setKind(id)}
              >
                {id === 'minimum' ? 'Minimum' : 'Recommended'}
              </button>
            ))}
          </div>
        ) : null}
      </div>
      <dl className="sh-facts">
        {(shown.length ? shown : recommended).map((row) => (
          <div key={row.label}>
            <dt>{row.label}</dt>
            <dd>{row.value}</dd>
          </div>
        ))}
      </dl>
    </section>
  )
}

/** Languages (design 01): which have text and which have voice. */
export function LanguagesCard({
  overview,
}: {
  overview: GameOverview | null | undefined
}) {
  const [all, setAll] = useState(false)
  const languages = overview?.languages ?? []
  if (languages.length === 0) return null
  const shown = all ? languages : languages.slice(0, 5)
  return (
    <section className="sh-card" aria-label="Languages">
      <div className="sh-card__head">
        <span className="sh-card__label">LANGUAGES</span>
        {languages.length > 5 ? (
          <button
            type="button"
            className="sh-ov__link"
            aria-expanded={all}
            onClick={() => setAll(!all)}
          >
            {all ? 'Fewer' : `${languages.length} ›`}
          </button>
        ) : null}
      </div>
      <table className="sh-ov__langs">
        <thead>
          <tr>
            <th scope="col">
              <span className="sr-only">Language</span>
            </th>
            <th scope="col">Text</th>
            <th scope="col">Voice</th>
          </tr>
        </thead>
        <tbody>
          {shown.map((language) => (
            <tr key={language.name}>
              <th scope="row">{language.name}</th>
              <td>{language.text ? '✓' : '—'}</td>
              <td>{language.voice ? '✓' : '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  )
}
