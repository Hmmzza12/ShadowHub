import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AchievementIcon } from './achievement-icon'
import { useAchievementReread, useIconsArriving } from './achievement-reread'
import {
  achievementIpc,
  type AchievementDetails,
  type AchievementItem,
} from '@/lib/achievement-ipc'
import { useIsStudio } from '@/features/appearance/appearance-context'
import { Icon } from '@/components/icons'
import { ago } from '@/features/shell/shell-data'
import {
  FILTER_LABELS,
  FILTERS,
  SORTS,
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
  type Sort,
} from './achievement-model'
import './achievement-panel.css'

/**
 * A game's Achievements tab (dec6-pack ach.html): a header with the ring, the numbers and the next
 * one up; filters with counts and a sort; rows with the icon, the unlock date or progress and how
 * rare each is. With nothing to show it is one compact card with the real reason, never "0 / 0".
 * The provider choice and the refresh sit behind a small Options menu.
 */
export function AchievementPanel({
  gameId,
  store,
}: {
  gameId: string
  /** The game's store, for the empty card ("Achievements for Epic Games Store games aren't available yet"). */
  store?: string | null
}) {
  const client = useQueryClient()
  const studio = useIsStudio()
  const [filter, setFilter] = useState<Filter>('all')
  const [sort, setSort] = useState<Sort>('rarest')
  const [menu, setMenu] = useState(false)
  const [correction, setCorrection] = useState<{
    item: AchievementItem
    unlocked: boolean
    reason: string
    reviewed: boolean
  } | null>(null)
  const key = ['achievements', gameId]
  const details = useQuery({
    queryKey: key,
    queryFn: () => achievementIpc.details(gameId),
    retry: false,
  })
  const accept = (data: AchievementDetails) => {
    client.setQueryData(key, data)
    void client.invalidateQueries({ queryKey: ['achievements', 'details'] })
    void client.invalidateQueries({ queryKey: ['library'] })
  }
  const select = useMutation({
    mutationFn: (providerId: string | null) =>
      achievementIpc.selectProvider(gameId, providerId),
    onSuccess: accept,
  })
  const refresh = useMutation({
    mutationFn: () => achievementIpc.refresh(gameId, null),
    onSuccess: accept,
    // A failed read (nothing listed yet) leaves its reason in the sync record: show that.
    onError: () => void details.refetch(),
  })
  const cancel = useMutation({
    mutationFn: (providerId: string) =>
      achievementIpc.cancel(gameId, providerId),
    onSuccess: () => void details.refetch(),
  })
  const correct = useMutation({
    mutationFn: () => {
      if (!correction?.reviewed || !details.data?.providerId)
        throw new Error('Review the correction before saving it.')
      return achievementIpc.correct(
        gameId,
        details.data.providerId,
        correction.item.id,
        correction.unlocked,
        correction.reason.trim(),
      )
    },
    onSuccess: (data) => {
      setCorrection(null)
      accept(data)
    },
  })

  const data = details.data
  useAchievementReread(gameId, data, refresh.mutate)
  useIconsArriving(data, details.refetch)

  // The menu closes on Escape and on a click anywhere else.
  const menuRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!menu) return
    const close = (event: Event) => {
      if (
        event instanceof KeyboardEvent
          ? event.key === 'Escape'
          : !menuRef.current?.contains(event.target as Node)
      )
        setMenu(false)
    }
    document.addEventListener('keydown', close)
    document.addEventListener('mousedown', close)
    return () => {
      document.removeEventListener('keydown', close)
      document.removeEventListener('mousedown', close)
    }
  }, [menu])

  if (details.isPending)
    return (
      <section className="ach" aria-label="Achievements" aria-busy="true">
        <p role="status" className="ach-note">
          Loading achievements…
        </p>
      </section>
    )
  if (details.isError || !data)
    return (
      <section className="ach" aria-label="Achievements">
        <p role="alert" className="ach-note">
          Achievements could not be loaded.{' '}
          <button
            type="button"
            className="ach-link"
            onClick={() => void details.refetch()}
          >
            Retry
          </button>
        </p>
      </section>
    )

  const selectedProvider = data.providers.find(
    (provider) => provider.id === data.providerId,
  )
  const refreshAvailable =
    selectedProvider?.availability === 'available' ||
    selectedProvider?.availability === 'degraded'
  const summary = summarize(data.items)
  const counts = countFilters(data.items)
  const visible = sorted(
    data.items.filter((item) => matches(item, filter)),
    sort,
  )
  const lastSync = data.sync?.lastSuccessAt ?? data.sync?.lastAttemptAt ?? null
  const mutationError =
    select.error ?? refresh.error ?? cancel.error ?? correct.error
  const [source, sourceNote] = sourceWords(data)
  const reading = refresh.isPending || select.isPending

  const options = data.providerId ? (
    <div className="ach-options" ref={menuRef}>
      <button
        type="button"
        className="ach-gear"
        aria-label="Options"
        aria-haspopup="true"
        aria-expanded={menu}
        onClick={() => setMenu((open) => !open)}
      >
        <Icon name="gear" size={16} />
      </button>
      {menu ? (
        <div className="ach-menu" role="group" aria-label="Achievement options">
          <div className="ach-menu__label">Achievements come from</div>
          <button
            type="button"
            role="menuitemradio"
            aria-checked={data.selectionMode === 'auto'}
            className="ach-menu__item"
            disabled={select.isPending}
            onClick={() => select.mutate(null)}
          >
            <span>
              Automatic
              {data.selectionMode === 'auto' && data.providerName
                ? ` (${data.providerName})`
                : ''}
            </span>
            {data.selectionMode === 'auto' ? <b aria-hidden="true">✓</b> : null}
          </button>
          {data.providers.map((provider) => (
            <button
              key={provider.id}
              type="button"
              role="menuitemradio"
              aria-checked={
                data.selectionMode === 'explicit' &&
                data.providerId === provider.id
              }
              className="ach-menu__item"
              disabled={select.isPending}
              onClick={() => select.mutate(provider.id)}
            >
              <span>
                {provider.kind === 'local'
                  ? `${provider.name} pack…`
                  : provider.name}
                {provider.availability === 'available' ||
                provider.availability === 'degraded' ? (
                  ''
                ) : (
                  <small>
                    {' · '}
                    {provider.availability === 'requires_configuration'
                      ? 'needs your Steam key (Settings)'
                      : provider.message}
                  </small>
                )}
              </span>
              {data.selectionMode === 'explicit' &&
              data.providerId === provider.id ? (
                <b aria-hidden="true">✓</b>
              ) : null}
            </button>
          ))}
          <div className="ach-menu__rule" />
          <button
            type="button"
            className="ach-menu__item"
            disabled={!refreshAvailable || refresh.isPending}
            onClick={() => refresh.mutate()}
          >
            <span>{refresh.isPending ? 'Refreshing…' : '↻ Refresh now'}</span>
          </button>
          {refresh.isPending && data.providerId ? (
            <button
              type="button"
              className="ach-menu__item"
              disabled={cancel.isPending}
              onClick={() => cancel.mutate(data.providerId!)}
            >
              <span>Cancel refresh</span>
            </button>
          ) : null}
          <div className="ach-menu__foot" role="status">
            {lastSync
              ? `Last read: ${new Date(lastSync).toLocaleString()}`
              : 'Not read yet'}
          </div>
        </div>
      ) : null}
    </div>
  ) : null

  const warnings = (
    <>
      {data.items.length && data.sync?.completeness === 'partial' ? (
        <p className="ach-warning">
          {data.sync.errorMessage ??
            'This result is incomplete. Existing unlocks were preserved.'}
        </p>
      ) : null}
      {mutationError ? (
        <p role="alert" className="ach-warning ach-warning--error">
          {errorMessage(mutationError)}
        </p>
      ) : null}
    </>
  )

  if (!data.items.length) {
    const reason = emptyReason(data, store)
    return (
      <section className="ach" aria-label="Achievements">
        <div className="ach-empty" role="status">
          <span className="ach-empty__icon" aria-hidden="true">
            <Icon name="trophy" size={22} />
          </span>
          <div className="ach-empty__text">
            <strong>No achievements to show</strong>
            <span>
              {reading ? 'Reading this game’s achievements…' : reason}
            </span>
          </div>
          {options}
        </div>
        {/* The reason is in the card: a failed read says the same thing, so it is not said twice. */}
        {mutationError && errorMessage(mutationError) !== reason ? (
          <p role="alert" className="ach-warning ach-warning--error">
            {errorMessage(mutationError)}
          </p>
        ) : null}
      </section>
    )
  }

  const percent = Math.round(summary.ratio * 100)
  const circumference = 2 * Math.PI * 40
  return (
    <section className="ach" aria-label="Achievements">
      <div className="ach-head">
        <div
          className="ach-ring"
          role="img"
          aria-label={`${percent}% of achievements unlocked`}
        >
          <svg width="96" height="96" viewBox="0 0 96 96" aria-hidden="true">
            <circle
              cx="48"
              cy="48"
              r="40"
              fill="none"
              className="ach-ring__track"
              strokeWidth="9"
            />
            <circle
              cx="48"
              cy="48"
              r="40"
              fill="none"
              className="ach-ring__value"
              strokeWidth="9"
              strokeLinecap="round"
              strokeDasharray={circumference}
              strokeDashoffset={circumference * (1 - summary.ratio)}
            />
          </svg>
          <b>{percent}%</b>
        </div>
        <dl className="ach-stats">
          <div className="ach-stat">
            <dt>UNLOCKED</dt>
            <dd className="ach-stat__v">
              {summary.unlocked} <small>/ {summary.total}</small>
            </dd>
            <dd className="ach-stat__s">
              {summary.lastUnlockedAt
                ? `last: ${ago(summary.lastUnlockedAt)}`
                : 'none yet'}
            </dd>
          </div>
          {summary.rarest ? (
            <div className="ach-stat">
              <dt>RAREST YOU HAVE</dt>
              <dd className="ach-stat__v ach-stat__v--rare">
                {formatPercent(summary.rarest.globalPercent!)}
              </dd>
              <dd className="ach-stat__s">{summary.rarest.name}</dd>
            </div>
          ) : null}
          <div className="ach-stat">
            <dt>FROM</dt>
            <dd className="ach-stat__v ach-stat__v--source">{source}</dd>
            <dd className="ach-stat__s">{sourceNote}</dd>
          </div>
        </dl>
        {summary.next ? (
          <div className="ach-next">
            <AchievementIcon
              path={summary.next.iconLockedPath ?? summary.next.iconPath}
              alt=""
              className="ach-icon ach-icon--locked"
            />
            <div>
              <div className="ach-next__label">
                NEXT UP · MOST PLAYERS HAVE IT
              </div>
              <div className="ach-next__name">{summary.next.name}</div>
              <div className="ach-next__line">
                {[
                  summary.next.description,
                  `${formatPercent(summary.next.globalPercent!)} of players`,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </div>
            </div>
          </div>
        ) : null}
      </div>

      <div className="ach-bar">
        <div
          className="ach-filters"
          role="group"
          aria-label="Achievement filters"
        >
          {FILTERS.map((value) => (
            <button
              type="button"
              key={value}
              className="ach-chip"
              aria-pressed={filter === value}
              onClick={() => setFilter(value)}
            >
              {FILTER_LABELS[value]} <i>{counts[value]}</i>
            </button>
          ))}
        </div>
        <label className="ach-sort">
          Sort
          <select
            value={sort}
            onChange={(event) => setSort(event.target.value as Sort)}
          >
            {SORTS.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        {options}
      </div>

      {visible.length ? (
        <ul className="ach-list" aria-label="Achievements">
          {visible.map((item, index) => (
            <AchievementRow
              key={item.id}
              item={item}
              rank={studio ? index + 1 : null}
              local={data.providerKind === 'local'}
              correctionPending={correct.isPending}
              onCorrect={(unlocked) =>
                setCorrection({ item, unlocked, reason: '', reviewed: false })
              }
            />
          ))}
        </ul>
      ) : (
        <p className="ach-note">No achievements match this filter.</p>
      )}
      {warnings}

      {correction ? (
        <div
          className="ach-correction"
          role="group"
          aria-label="Local achievement correction"
        >
          <p>
            Set <strong>{displayName(correction.item)}</strong> to{' '}
            <strong>{correction.unlocked ? 'unlocked' : 'locked'}</strong>?
          </p>
          <label htmlFor="achievement-correction-reason">
            Reason for correction
          </label>
          <input
            id="achievement-correction-reason"
            value={correction.reason}
            maxLength={512}
            disabled={correct.isPending || correction.reviewed}
            onChange={(event) =>
              setCorrection({
                ...correction,
                reason: event.target.value,
                reviewed: false,
              })
            }
          />
          <p>
            This appends separate user evidence. It does not alter official
            provider history.
          </p>
          {correction.reviewed ? (
            <>
              <p role="status">Review complete. Save this correction?</p>
              <button
                type="button"
                disabled={correct.isPending}
                onClick={() => correct.mutate()}
              >
                {correct.isPending ? 'Saving...' : 'Confirm correction'}
              </button>
              <button
                type="button"
                disabled={correct.isPending}
                onClick={() =>
                  setCorrection({ ...correction, reviewed: false })
                }
              >
                Edit reason
              </button>
            </>
          ) : (
            <button
              type="button"
              disabled={!correction.reason.trim() || correct.isPending}
              onClick={() => setCorrection({ ...correction, reviewed: true })}
            >
              Review correction
            </button>
          )}
          <button
            type="button"
            disabled={correct.isPending}
            onClick={() => setCorrection(null)}
          >
            Cancel correction
          </button>
        </div>
      ) : null}
    </section>
  )
}

function AchievementRow({
  item,
  rank,
  local,
  correctionPending,
  onCorrect,
}: {
  item: AchievementItem
  /** Studio numbers its rows like tracks (ST5). */
  rank: number | null
  local: boolean
  correctionPending: boolean
  onCorrect: (unlocked: boolean) => void
}) {
  const concealed = isConcealed(item)
  const unlocked = item.state === 'unlocked'
  const icon = unlocked ? item.iconPath : (item.iconLockedPath ?? item.iconPath)
  const hasProgress =
    !unlocked &&
    item.progressCurrent !== null &&
    item.progressTarget !== null &&
    item.progressTarget > 0
  return (
    <li className={`ach-row ach-row--${item.state}`}>
      {rank === null ? null : (
        <span className="ach-rank" aria-hidden="true">
          {String(rank).padStart(2, '0')}
        </span>
      )}
      {concealed ? (
        <span
          className="ach-icon ach-icon--locked ach-icon--secret"
          aria-hidden="true"
        >
          ?
        </span>
      ) : (
        <AchievementIcon
          path={icon}
          alt=""
          className={unlocked ? 'ach-icon' : 'ach-icon ach-icon--locked'}
        />
      )}
      <div className="ach-row__text">
        <div className="ach-row__name">
          <strong>{concealed ? 'Hidden achievement' : item.name}</strong>
          {isRare(item) ? <span className="ach-tag">RARE</span> : null}
          {item.userCorrected ? (
            <span className="ach-tag ach-tag--plain">User corrected</span>
          ) : null}
        </div>
        <p>
          {concealed
            ? 'Keep playing to reveal it'
            : (item.description ?? 'No description provided.')}
        </p>
        {local ? (
          <button
            type="button"
            className="ach-link"
            disabled={correctionPending}
            onClick={() => onCorrect(!unlocked)}
          >
            Correct to {unlocked ? 'locked' : 'unlocked'}
          </button>
        ) : null}
      </div>
      <div className="ach-side achievement-side">
        {unlocked ? (
          <span className="ach-side__state ach-side__state--on">
            {item.unlockedAt
              ? `Unlocked · ${new Date(item.unlockedAt).toLocaleDateString(
                  undefined,
                  { year: 'numeric', month: 'short', day: 'numeric' },
                )}`
              : 'Unlocked'}
          </span>
        ) : concealed ? null : (
          <span className="ach-side__state">
            {hasProgress
              ? `Locked · ${formatCount(item.progressCurrent!)} / ${formatCount(item.progressTarget!)}`
              : item.state === 'locked'
                ? 'Locked'
                : 'Status unknown'}
          </span>
        )}
        {hasProgress && !concealed ? (
          <span
            className="ach-bar-mini"
            role="progressbar"
            aria-label="Progress"
            aria-valuemin={0}
            aria-valuemax={item.progressTarget!}
            aria-valuenow={item.progressCurrent!}
          >
            <i
              style={{
                width: `${Math.min(100, (item.progressCurrent! / item.progressTarget!) * 100)}%`,
              }}
            />
          </span>
        ) : null}
        {item.globalPercent === null ? null : (
          <span className="ach-side__rarity">
            {formatPercent(item.globalPercent)} of players
          </span>
        )}
      </div>
    </li>
  )
}

function displayName(item: AchievementItem) {
  return isConcealed(item) ? 'Hidden achievement' : item.name
}

function formatCount(value: number) {
  return value.toLocaleString(undefined, { maximumFractionDigits: 1 })
}

function errorMessage(error: unknown) {
  return typeof error === 'string'
    ? error
    : error instanceof Error
      ? error.message
      : 'Achievement operation failed. Try again.'
}
