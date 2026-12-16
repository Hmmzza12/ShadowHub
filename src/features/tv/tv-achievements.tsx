import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useAchievements } from '@/features/details/details-data'
import { AchievementIcon } from '@/features/library/achievement-icon'
import {
  FILTER_LABELS,
  byHandTag,
  canCreateCustom,
  canTickItem,
  countFilters,
  emptyReason,
  filtersFor,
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
import { CustomIcon } from '@/features/library/custom-achievements'
import { tickToast } from '@/features/achievements/unlock-toasts'
import { couchIpcFree } from '@/features/artwork/desktop-switch'
import { toasts } from '@/features/feedback/toast-queue'
import { playSound } from '@/features/sound/engine'
import { achievementIpc, type AchievementItem } from '@/lib/achievement-ipc'
import { tvModal } from './tv-modal-store'
import './tv-achievements.css'

/** D7: nothing to show is a centred card with the real reason, on every theme. */
function Empty({ line, onCreate }: { line: string; onCreate?: () => void }) {
  return (
    <div className="tv-empty tv-empty--panel">
      <span className="tv-empty__icon" aria-hidden="true">
        ★
      </span>
      <h2>No achievements to show</h2>
      <p>{line}</p>
      {onCreate ? (
        <button type="button" className="tv-ach__filter" onClick={onCreate}>
          Create custom achievements
        </button>
      ) : null}
    </div>
  )
}

/** Making or changing an achievement needs a keyboard: asks, and goes to the desktop when they want to. */
async function editOnDesktop() {
  const go = await tvModal.needsDesktop(
    'Creating and editing your own achievements',
    'This needs the desktop',
    'needs a keyboard',
  )
  if (go) couchIpcFree()
}

const RING_RADIUS = 40
const RING_LENGTH = 2 * Math.PI * RING_RADIUS

/**
 * The TV Achievements tab, the same data as the desktop tab (ach.html): a header with the ring, the
 * count and the facts, the filters in one row, then the achievements, each with its icon, when it
 * unlocked or how far it is, and how rare. Rows and filters take focus, so the D-pad walks them and
 * the panel scrolls. On achievements the person tracks themselves ("Manual", "Custom"), A asks and then
 * ticks or unticks; making and editing them is the desktop's (Round 3A).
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
  const tick = useMutation({
    mutationFn: ({ item, on }: { item: AchievementItem; on: boolean }) =>
      achievementIpc.tick(gameId, item.id, on),
    onSuccess: (fresh, { item, on }) => {
      client.setQueryData(['achievements', 'details', gameId], fresh)
      void client.invalidateQueries({ queryKey: ['library'] })
      if (!on) return
      playSound('achievement')
      toasts.done(tickToast(item.name))
    },
    onError: (error) =>
      void tvModal.ask({
        title: 'That could not be saved',
        body: typeof error === 'string' ? error : 'Try again in a moment.',
        buttons: [{ id: 'ok', label: 'Close' }],
      }),
  })
  const askTick = async (item: AchievementItem) => {
    if (tick.isPending) return
    const on = item.state !== 'unlocked'
    const name = isConcealed(item)
      ? 'this hidden achievement'
      : `“${item.name}”`
    const answer = await tvModal.ask({
      icon: on ? { glyph: '★', tone: 'ok' } : undefined,
      title: on ? `Mark ${name} as unlocked?` : `Mark ${name} as locked?`,
      body: on
        ? 'It is dated today. You can change the date on the desktop.'
        : 'Its unlock date is removed.',
      buttons: [
        { id: 'no', label: 'Cancel', safe: true },
        {
          id: 'yes',
          label: on ? 'Mark as unlocked' : 'Mark as locked',
          tone: on ? 'primary' : 'danger',
        },
      ],
    })
    if (answer === 'yes') tick.mutate({ item, on })
  }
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
        onCreate={
          !refresh.isPending && canCreateCustom(data)
            ? () => void editOnDesktop()
            : undefined
        }
      />
    )
  const summary = summarize(data.items)
  const counts = countFilters(data.items)
  const custom = data.mode === 'custom'
  const filters = filtersFor(data)
  const shownFilter = filters.includes(filter) ? filter : 'all'
  const shown = sorted(
    data.items.filter((item) => matches(item, shownFilter)),
    custom ? 'default' : 'rarest',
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
        {filters.map((id) => (
          <button
            key={id}
            type="button"
            className="tv-ach__filter"
            aria-pressed={shownFilter === id}
            onClick={() => setFilter(id)}
          >
            {FILTER_LABELS[id]} {counts[id]}
          </button>
        ))}
        {custom ? (
          <button
            type="button"
            className="tv-ach__filter"
            onClick={() => void editOnDesktop()}
          >
            Create or edit…
          </button>
        ) : null}
      </div>
      <ul className="tv-ach__items" aria-label="Achievements">
        {shown.map((item) => {
          const concealed = isConcealed(item)
          const unlocked = item.state === 'unlocked'
          const target = item.progressTarget
          const current = item.progressCurrent
          const byHand = byHandTag(item)
          const tickable = canTickItem(data, item)
          return (
            <li
              key={item.id}
              className="tv-ach__item"
              data-state={item.state}
              tabIndex={0}
              onClick={tickable ? () => void askTick(item) : undefined}
              onKeyDown={
                tickable
                  ? (event) => {
                      // The controller's A clicks; a keyboard's Enter on a row does not by itself.
                      if (event.key !== 'Enter') return
                      event.preventDefault()
                      void askTick(item)
                    }
                  : undefined
              }
            >
              {concealed ? (
                <span
                  className="tv-ach__icon tv-ach__icon--locked tv-ach__icon--secret"
                  aria-hidden="true"
                >
                  ?
                </span>
              ) : item.evidenceKind === 'custom' ? (
                <CustomIcon
                  item={item}
                  locked={!unlocked}
                  base="tv-ach__icon"
                />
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
                  {byHand ? (
                    <i className="tv-ach__tag tv-ach__tag--plain">{byHand}</i>
                  ) : null}
                </b>
                <span>
                  {concealed
                    ? custom
                      ? 'Hidden until you unlock it'
                      : 'Keep playing to reveal it'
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
