import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  achievementIpc,
  type AchievementDetails,
  type AchievementItem,
} from '@/lib/achievement-ipc'

type Filter = 'all' | 'unlocked' | 'locked' | 'rare'

export function AchievementPanel({ gameId }: { gameId: string }) {
  const client = useQueryClient()
  const [filter, setFilter] = useState<Filter>('all')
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

  if (details.isPending)
    return (
      <section className="achievement-panel" aria-label="Achievements">
        <h3>Achievements</h3>
        <p role="status">Loading cached achievements...</p>
      </section>
    )
  if (details.isError || !details.data)
    return (
      <section className="achievement-panel" aria-label="Achievements">
        <h3>Achievements</h3>
        <p role="alert">
          Cached achievements could not be loaded.{' '}
          <button type="button" onClick={() => void details.refetch()}>
            Retry
          </button>
        </p>
      </section>
    )

  const data = details.data
  const selectedProvider = data.providers.find(
    (provider) => provider.id === data.providerId,
  )
  const refreshAvailable =
    selectedProvider?.availability === 'available' ||
    selectedProvider?.availability === 'degraded'
  const visible = data.items.filter((item) => {
    if (filter === 'unlocked') return item.state === 'unlocked'
    if (filter === 'locked') return item.state === 'locked'
    if (filter === 'rare')
      return item.globalPercent !== null && item.globalPercent <= 10
    return true
  })
  const providerValue = data.selectionMode === 'explicit' ? data.providerId : ''
  const lastSync = data.sync?.lastSuccessAt ?? data.sync?.lastAttemptAt
  const mutationError =
    select.error ?? refresh.error ?? cancel.error ?? correct.error

  return (
    <section className="achievement-panel" aria-label="Achievements">
      <div className="achievement-heading">
        <div>
          <h3>Achievements</h3>
          <p className="achievement-total" aria-live="polite">
            <strong>
              {data.unlocked} / {data.total}
            </strong>{' '}
            unlocked
            {data.completionPercent === null
              ? ''
              : ` · ${formatPercent(data.completionPercent)} complete`}
          </p>
        </div>
        <span
          className={`provider-badge provider-${data.providerKind ?? 'none'}`}
        >
          {data.providerName ?? 'No provider'}
          {data.providerKind ? ` · ${data.providerKind}` : ''}
        </span>
      </div>

      <div className="achievement-progress" aria-hidden="true">
        <span style={{ width: `${data.completionPercent ?? 0}%` }} />
      </div>

      <div className="achievement-tools">
        <label>
          Achievement provider
          <select
            value={providerValue ?? ''}
            disabled={select.isPending || refresh.isPending}
            onChange={(event) =>
              select.mutate(
                event.target.value === '' ? null : event.target.value,
              )
            }
          >
            <option value="">Auto</option>
            {data.providers.map((provider) => (
              <option key={provider.id} value={provider.id}>
                {provider.name} ({provider.kind})
                {provider.availability === 'available' ? '' : ' · unavailable'}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          disabled={!data.providerId || !refreshAvailable || refresh.isPending}
          onClick={() => refresh.mutate()}
        >
          {refresh.isPending ? 'Refreshing...' : 'Refresh achievements'}
        </button>
        {refresh.isPending && data.providerId ? (
          <button
            type="button"
            disabled={cancel.isPending}
            onClick={() => cancel.mutate(data.providerId!)}
          >
            Cancel refresh
          </button>
        ) : null}
      </div>

      <p className="achievement-status" role="status">
        {refresh.isPending ? 'Refreshing achievement data.' : data.message}
        {lastSync
          ? ` Last sync: ${new Date(lastSync).toLocaleString()}.`
          : ' No completed sync yet.'}
      </p>
      {data.sync?.completeness === 'partial' ? (
        <p className="achievement-warning">
          This result is incomplete. Existing unlocks were preserved.
        </p>
      ) : null}
      {data.sync?.errorMessage ? (
        <p className="achievement-warning">
          {data.sync.errorMessage}
          {data.sync.errorCode ? ` (${data.sync.errorCode})` : ''}
        </p>
      ) : null}
      {mutationError ? (
        <p role="alert" className="form-error">
          {errorMessage(mutationError)}
        </p>
      ) : null}

      {data.providers.length > 1 ? (
        <details>
          <summary>Provider availability</summary>
          <ul className="provider-status-list">
            {data.providers.map((provider) => (
              <li key={provider.id}>
                <strong>{provider.name}</strong> ·{' '}
                {availabilityLabel(provider.availability)} · {provider.message}
                {provider.cached ? ' · cached data available' : ''}
              </li>
            ))}
          </ul>
        </details>
      ) : null}

      {data.items.length ? (
        <>
          <div className="achievement-filters" aria-label="Achievement filters">
            {(['all', 'unlocked', 'locked', 'rare'] as const).map((value) => (
              <button
                type="button"
                key={value}
                aria-pressed={filter === value}
                onClick={() => setFilter(value)}
              >
                {filterLabel(value)}
              </button>
            ))}
          </div>
          {visible.length ? (
            <ul className="achievement-list">
              {visible.map((item) => (
                <AchievementRow
                  key={item.id}
                  item={item}
                  local={data.providerKind === 'local'}
                  correctionPending={correct.isPending}
                  onCorrect={(unlocked) =>
                    setCorrection({
                      item,
                      unlocked,
                      reason: '',
                      reviewed: false,
                    })
                  }
                />
              ))}
            </ul>
          ) : (
            <p>No achievements match this filter.</p>
          )}
        </>
      ) : (
        <p className="achievement-empty">
          {data.providerId
            ? 'No cached achievements are available for this provider.'
            : 'No achievement provider supports this game yet.'}
        </p>
      )}

      {correction ? (
        <div
          className="achievement-correction"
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
  local,
  correctionPending,
  onCorrect,
}: {
  item: AchievementItem
  local: boolean
  correctionPending: boolean
  onCorrect: (unlocked: boolean) => void
}) {
  const concealed = item.hidden && item.state !== 'unlocked'
  const icon =
    item.state === 'unlocked'
      ? item.iconPath
      : (item.iconLockedPath ?? item.iconPath)
  return (
    <li className={`achievement-row achievement-${item.state}`}>
      <AchievementIcon path={icon} alt={concealed ? '' : item.name} />
      <div>
        <div className="achievement-name">
          <strong>{concealed ? 'Hidden achievement' : item.name}</strong>
          <span>{stateLabel(item.state)}</span>
          {item.userCorrected ? <span>User corrected</span> : null}
        </div>
        <p>
          {concealed
            ? 'Unlock this achievement to reveal its details.'
            : (item.description ?? 'No description provided.')}
        </p>
        <p className="achievement-meta">
          {item.unlockedAt && item.state === 'unlocked'
            ? `Unlocked ${new Date(item.unlockedAt).toLocaleString()} · `
            : ''}
          {item.globalPercent === null
            ? 'Global rarity unavailable'
            : `${formatPercent(item.globalPercent)} of players`}
          {item.progressCurrent !== null && item.progressTarget !== null
            ? ` · Progress ${item.progressCurrent} / ${item.progressTarget}`
            : ''}
        </p>
        {local ? (
          <button
            type="button"
            disabled={correctionPending}
            onClick={() => onCorrect(item.state !== 'unlocked')}
          >
            Correct to {item.state === 'unlocked' ? 'locked' : 'unlocked'}
          </button>
        ) : null}
      </div>
    </li>
  )
}

function AchievementIcon({ path, alt }: { path: string | null; alt: string }) {
  const image = useQuery({
    queryKey: ['achievement-icon', path],
    queryFn: () => achievementIpc.icon(path!),
    enabled: Boolean(path),
    staleTime: Infinity,
    retry: false,
  })
  const ref = useRef<HTMLImageElement>(null)
  useEffect(() => {
    if (!image.data) return
    const url = URL.createObjectURL(
      new Blob([image.data], { type: 'image/png' }),
    )
    if (ref.current) ref.current.src = url
    return () => URL.revokeObjectURL(url)
  }, [image.data])
  return image.data ? (
    <img ref={ref} alt={alt} loading="lazy" decoding="async" />
  ) : (
    <span className="achievement-icon-fallback" aria-hidden="true">
      {alt.slice(0, 1).toLocaleUpperCase() || '?'}
    </span>
  )
}

function displayName(item: AchievementItem) {
  return item.hidden && item.state !== 'unlocked'
    ? 'Hidden achievement'
    : item.name
}

function stateLabel(state: AchievementItem['state']) {
  if (state === 'unlocked') return 'Unlocked'
  if (state === 'locked') return 'Locked'
  return 'Status unknown'
}

function formatPercent(value: number) {
  return `${value.toLocaleString(undefined, { maximumFractionDigits: 1 })}%`
}

function availabilityLabel(value: string) {
  return value.replaceAll('_', ' ')
}

function filterLabel(value: Filter) {
  return {
    all: 'All',
    unlocked: 'Unlocked',
    locked: 'Locked',
    rare: 'Rare',
  }[value]
}

function errorMessage(error: unknown) {
  return typeof error === 'string'
    ? error
    : error instanceof Error
      ? error.message
      : 'Achievement operation failed. Try again.'
}
