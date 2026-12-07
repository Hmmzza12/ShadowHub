import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useAchievements } from '@/features/details/details-data'
import { AchievementIcon } from '@/features/library/achievement-icon'
import {
  FILTER_LABELS,
  FILTERS,
  countFilters,
  emptyReason,
  formatPercent,
  isConcealed,
  isRare,
  matches,
  sorted,
  sourceWords,
  summarize,
  type Filter,
} from '@/features/library/achievement-model'
import {
  useAchievementReread,
  useIconsArriving,
} from '@/features/library/achievement-reread'
import { achievementIpc } from '@/lib/achievement-ipc'
import './tv-achievements.css'

/** D7: nothing to show is a centred card with the real reason, on every theme. */
function Empty({ line }: { line: string }) {
  return (
    <div className="tv-empty tv-empty--panel">
      <span className="tv-empty__icon" aria-hidden="true">
        ★
      </span>
      <h2>No achievements to show</h2>
      <p>{line}</p>
    </div>
  )
}

const RING_RADIUS = 40
const RING_LENGTH = 2 * Math.PI * RING_RADIUS

/**
 * The TV Achievements tab, the same data as the desktop tab (ach.html): a header with the ring, the
 * count and the facts, the filters in one row, then the achievements, each with its icon, when it
 * unlocked or how far it is, and how rare. Rows and filters take focus, so the D-pad walks them and
 * the panel scrolls.
 */
export function TvAchievements({
  gameId,
  store,
}: {
  gameId: string
  store: string | null
}) {
  const client = useQueryClient()
  const achievements = useAchievements(gameId)
  const data = achievements.data
  const [filter, setFilter] = useState<Filter>('all')
  const refresh = useMutation({
    mutationFn: () => achievementIpc.refresh(gameId, null),
    onSuccess: (fresh) => {
      client.setQueryData(['achievements', 'details', gameId], fresh)
      void client.invalidateQueries({ queryKey: ['library'] })
    },
    onError: () => void achievements.refetch(),
  })
  useAchievementReread(gameId, data, refresh.mutate)
  useIconsArriving(data, achievements.refetch)
  if (!data) return null
  if (!data.items.length)
    return (
      <Empty
        line={
          refresh.isPending
            ? 'Reading this game’s achievements…'
            : emptyReason(data, store)
        }
      />
    )
  const summary = summarize(data.items)
  const counts = countFilters(data.items)
  const shown = sorted(
    data.items.filter((item) => matches(item, filter)),
    'rarest',
  )
  const [source, sourceNote] = sourceWords(data)
  const percent = Math.round(summary.ratio * 100)
  return (
    <div className="tv-ach">
      <div className="tv-ach__head">
        <span
          className="tv-ach__ring"
          role="img"
          aria-label={`${percent}% of achievements unlocked`}
        >
          <svg viewBox="0 0 100 100" aria-hidden="true">
            <circle
              className="tv-ach__ring-track"
              cx="50"
              cy="50"
              r={RING_RADIUS}
            />
            <circle
              className="tv-ach__ring-value"
              cx="50"
              cy="50"
              r={RING_RADIUS}
              strokeDasharray={RING_LENGTH}
              strokeDashoffset={RING_LENGTH * (1 - summary.ratio)}
            />
          </svg>
          <b>{percent}%</b>
        </span>
        <span className="tv-ach__count">
          <b>
            {summary.unlocked} / {summary.total}
          </b>
          <span>unlocked</span>
        </span>
        <dl className="tv-ach__facts">
          {summary.rarest ? (
            <div>
              <dt>RAREST YOU HAVE</dt>
              <dd>
                {formatPercent(summary.rarest.globalPercent!)} ·{' '}
                {summary.rarest.name}
              </dd>
            </div>
          ) : null}
          {summary.next ? (
            <div>
              <dt>NEXT UP</dt>
              <dd>
                {summary.next.name} ·{' '}
                {formatPercent(summary.next.globalPercent!)}
              </dd>
            </div>
          ) : null}
          <div>
            <dt>FROM</dt>
            <dd>
              {source} · {sourceNote}
            </dd>
          </div>
        </dl>
      </div>
      <div
        className="tv-ach__filters"
        role="group"
        aria-label="Achievement filters"
      >
        {FILTERS.map((id) => (
          <button
            key={id}
            type="button"
            className="tv-ach__filter"
            aria-pressed={filter === id}
            onClick={() => setFilter(id)}
          >
            {FILTER_LABELS[id]} {counts[id]}
          </button>
        ))}
      </div>
      <ul className="tv-ach__items" aria-label="Achievements">
        {shown.map((item) => {
          const concealed = isConcealed(item)
          const unlocked = item.state === 'unlocked'
          const target = item.progressTarget
          const current = item.progressCurrent
          return (
            <li
              key={item.id}
              className="tv-ach__item"
              data-state={item.state}
              tabIndex={0}
            >
              {concealed ? (
                <span
                  className="tv-ach__icon tv-ach__icon--locked tv-ach__icon--secret"
                  aria-hidden="true"
                >
                  ?
                </span>
              ) : (
                <AchievementIcon
                  path={
                    unlocked
                      ? item.iconPath
                      : (item.iconLockedPath ?? item.iconPath)
                  }
                  className={
                    unlocked
                      ? 'tv-ach__icon'
                      : 'tv-ach__icon tv-ach__icon--locked'
                  }
                />
              )}
              <span className="tv-ach__text">
                <b>
                  {concealed ? 'Hidden achievement' : item.name}
                  {isRare(item) ? <i className="tv-ach__tag">RARE</i> : null}
                </b>
                <span>
                  {concealed
                    ? 'Keep playing to reveal it'
                    : (item.description ?? '')}
                </span>
                {unlocked && item.unlockedAt ? (
                  <span className="tv-ach__date">
                    {`Unlocked · ${new Date(item.unlockedAt).toLocaleDateString(
                      [],
                      { day: 'numeric', month: 'short', year: 'numeric' },
                    )}`}
                  </span>
                ) : !unlocked && !concealed && current !== null && target ? (
                  <span className="tv-meter" aria-hidden="true">
                    <span
                      style={{
                        width: `${Math.min(100, (current / target) * 100)}%`,
                      }}
                    />
                  </span>
                ) : null}
              </span>
              <span className="tv-ach__rarity">
                {item.globalPercent === null
                  ? ''
                  : formatPercent(item.globalPercent)}
              </span>
            </li>
          )
        })}
      </ul>
      <p className="tv-ach__showing">
        Showing {shown.length} of {data.items.length}
      </p>
    </div>
  )
}
