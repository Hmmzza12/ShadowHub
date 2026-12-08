import { useState } from 'react'
import { CountUp } from '@/features/motion/count-up'
import { useNavigate } from '@tanstack/react-router'
import { Button } from '@/components/feedback/button'
import { CachedArtwork } from '@/features/library/cached-artwork'
import {
  durationText,
  hoursText,
  type StatsStore,
  type StatsView,
} from '@/lib/stats-ipc'
import { bucketLabel, biggest, useStats, versus } from './stats-data'
import './stats.css'

/** A year always shows twelve months, so a quiet month is a short bar, not a missing one. */
function filled(view: StatsView) {
  if (view.period !== 'year') return view.buckets
  return Array.from({ length: 12 }, (_, index) => ({
    key: index + 1,
    ms: view.buckets.find((bucket) => bucket.key === index + 1)?.ms ?? 0,
  }))
}

const STORE_SHADES = [
  'var(--sh-saves)',
  'var(--sh-accent)',
  'var(--sh-warning)',
]

function StoreBar({ stores, total }: { stores: StatsStore[]; total: number }) {
  if (!stores.length || total <= 0) return null
  const share = (store: StatsStore) => (store.ms / total) * 100
  return (
    <div className="sh-statp__stores">
      <h3 className="sh-statp__label">By store</h3>
      <div className="sh-statp__storebar" role="img" aria-label="Play by store">
        {stores.map((store, index) => (
          <i
            key={store.storeId}
            style={{
              width: `${share(store)}%`,
              background: STORE_SHADES[index] ?? 'var(--sh-text-3)',
            }}
          />
        ))}
      </div>
      <ul className="sh-statp__legend">
        {stores.map((store, index) => (
          <li key={store.storeId}>
            <i
              style={{
                background: STORE_SHADES[index] ?? 'var(--sh-text-3)',
              }}
              aria-hidden="true"
            />
            {store.label} {Math.round(share(store))}%
          </li>
        ))}
      </ul>
    </div>
  )
}

/** DISCOVER › Stats (C2): year totals, hours per month, most played, by store, and Year in review. */
export function StatsPage() {
  const navigate = useNavigate()
  const [period, setPeriod] = useState<StatsView['period']>('year')
  const [year, setYear] = useState<number | null>(null)
  const stats = useStats(period, period === 'year' ? year : null)
  const view = stats.data
  const years = view?.years ?? []
  const label =
    period === 'month'
      ? 'this month'
      : period === 'all'
        ? 'all time'
        : String(view?.year ?? '')
  const top = view?.mostPlayed[0]?.ms ?? 0
  const peak = Math.max(0, ...(view?.buckets.map((bucket) => bucket.ms) ?? []))
  const compare = view ? versus(view) : null
  const empty = view && view.playedMs + view.storeExtraMs <= 0
  return (
    <section className="sh-stats-page" aria-labelledby="stats-title">
      <header className="sh-statp__head">
        <h1 id="stats-title">Stats</h1>
        <p>Playtime counted by SHADOW HUB on this PC.</p>
        <div className="sh-statp__tabs" role="group" aria-label="Period">
          <button
            type="button"
            aria-pressed={period === 'month'}
            onClick={() => setPeriod('month')}
          >
            This month
          </button>
          <button
            type="button"
            aria-pressed={period === 'year'}
            onClick={() => setPeriod('year')}
          >
            {view?.period === 'year'
              ? view.year
              : (year ?? new Date().getFullYear())}
          </button>
          <button
            type="button"
            aria-pressed={period === 'all'}
            onClick={() => setPeriod('all')}
          >
            All time
          </button>
          {period === 'year' && years.length > 1 ? (
            <label className="sh-statp__yearpick">
              <span className="sr-only">Year</span>
              <select
                value={view?.year}
                onChange={(event) => setYear(Number(event.target.value))}
              >
                {years.map((value) => (
                  <option key={value} value={value}>
                    {value}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
        </div>
      </header>

      {stats.isError ? (
        <div className="sh-alert sh-alert--problem" role="alert">
          <span>
            <b>Stats couldn’t be read.</b> Your play history is still on this
            PC.
          </span>
          <span className="sh-alert__actions">
            <Button variant="secondary" onClick={() => void stats.refetch()}>
              Try again
            </Button>
          </span>
        </div>
      ) : null}
      {stats.isPending ? (
        <p className="sh-statp__empty" role="status" aria-busy="true">
          Adding up your play…
        </p>
      ) : null}
      {empty ? (
        <p className="sh-statp__empty">
          No play recorded{' '}
          {label === 'all time'
            ? 'yet'
            : label === 'this month'
              ? 'this month yet'
              : `in ${label}`}
          . Play a game from SHADOW HUB and its hours show up here.
        </p>
      ) : null}

      {view && !empty ? (
        <>
          <div className="sh-statp__cards" role="group" aria-label="Totals">
            <div className="sh-statp__card">
              <span className="sh-statp__label">
                Played {label === 'all time' ? 'in all' : label}
              </span>
              <strong>
                <CountUp
                  value={view.playedMs + view.storeExtraMs}
                  format={hoursText}
                />
              </strong>
              <span>
                {view.storeExtraMs > 0
                  ? 'incl. Steam'
                  : (compare ?? 'Recorded sessions only')}
              </span>
            </div>
            <div className="sh-statp__card">
              <span className="sh-statp__label">Games played</span>
              <strong>
                <CountUp value={view.gamesPlayed} index={1} />
              </strong>
              <span>{view.firstTime} for the first time</span>
            </div>
            <div className="sh-statp__card">
              <span className="sh-statp__label">Completed</span>
              <strong>
                <CountUp value={view.completed} index={2} />
              </strong>
              <span>Status set to Completed</span>
            </div>
            <div className="sh-statp__card">
              <span className="sh-statp__label">Longest session</span>
              <strong>
                {view.longest ? durationText(view.longest.ms) : '–'}
              </strong>
              <span>
                {view.longest
                  ? `${view.longest.title} · ${new Date(view.longest.startedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`
                  : 'No session yet'}
              </span>
            </div>
          </div>

          <div className="sh-statp__panels">
            <section className="sh-statp__panel" aria-label="Hours">
              <h2 className="sh-statp__panel-title">
                {period === 'all'
                  ? 'Hours per year'
                  : period === 'month'
                    ? 'Hours per day'
                    : 'Hours per month'}
                {biggest(view) ? ` · ${biggest(view)}` : ''}
              </h2>
              <div className="sh-statp__chart" role="list" aria-label="Hours">
                {filled(view).map((bucket) => (
                  <div
                    key={bucket.key}
                    className="sh-statp__bar"
                    role="listitem"
                    aria-label={`${bucketLabel(view, bucket.key)}: ${hoursText(bucket.ms)}`}
                  >
                    <i
                      data-peak={bucket.ms === peak || undefined}
                      style={{
                        height: `${peak ? Math.max(4, (bucket.ms / peak) * 100) : 0}%`,
                      }}
                    />
                    <span aria-hidden="true">
                      {bucketLabel(view, bucket.key)}
                    </span>
                  </div>
                ))}
              </div>
            </section>
            <section className="sh-statp__panel" aria-label="Most played">
              <h2 className="sh-statp__panel-title">Most played</h2>
              <ol className="sh-statp__top">
                {view.mostPlayed.map((game) => (
                  <li key={game.gameId}>
                    <span className="sh-statp__cover" aria-hidden="true">
                      {game.coverId ? (
                        <CachedArtwork
                          id={game.coverId}
                          alt=""
                          className="sh-statp__cover-image"
                          fallback={null}
                        />
                      ) : null}
                    </span>
                    <span className="sh-statp__title">{game.title}</span>
                    <span className="sh-statp__meter" aria-hidden="true">
                      <i
                        style={{ width: `${top ? (game.ms / top) * 100 : 0}%` }}
                      />
                    </span>
                    <span className="sh-statp__hours">
                      {hoursText(game.ms)}
                    </span>
                  </li>
                ))}
              </ol>
              <StoreBar stores={view.byStore} total={view.playedMs} />
            </section>
          </div>

          {view.period === 'year' ? (
            <div className="sh-statp__year">
              <span className="sh-statp__year-text">
                <b>Your {view.year} in games is ready</b>
                <span>A short recap you can keep or share as an image.</span>
              </span>
              <Button
                onClick={() =>
                  void navigate({
                    to: '/discover/$page',
                    params: { page: 'year' },
                  })
                }
              >
                Open Year in review
              </Button>
            </div>
          ) : null}
        </>
      ) : null}
    </section>
  )
}
