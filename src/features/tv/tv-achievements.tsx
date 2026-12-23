import { useEffect, useState } from 'react'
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
import { daysAgo } from '@/features/library/custom-achievement-model'
import { CustomIcon } from '@/features/library/custom-achievements'
import { rarityWords, unlockWords } from '@/features/library/achievement-words'
import { tickToast } from '@/features/achievements/unlock-toasts'
import { couchIpcFree } from '@/features/artwork/desktop-switch'
import { toasts } from '@/features/feedback/toast-queue'
import { motionAllowed } from '@/features/motion/motion'
import { playSound } from '@/features/sound/engine'
import { achievementIpc, type AchievementItem } from '@/lib/achievement-ipc'
import { tvModal } from './tv-modal-store'
import './tv-achievements.css'

/**
 * How many rows are drawn: a screenful with the tab, so that it opens at once, and the rest a few at a time as soon as
 * the page has stopped moving. All of them at once when nothing moves.
 */
function useRowsDrawn(total: number) {
  const [drawn, setDrawn] = useState(() =>
    motionAllowed() ? 16 : Number.POSITIVE_INFINITY,
  )
  const more = drawn < total
  useEffect(() => {
    if (!more) return
    const timer = setTimeout(
      () => setDrawn((now) => now + 20),
      drawn === 16 ? 300 : 30,
    )
    return () => clearTimeout(timer)
  }, [drawn, more])
  return drawn
}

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
 * the panel scrolls. A opens an achievement's details; on ones the person tracks themselves ("Manual",
 * "Custom") it can be ticked, unticked or dated there. Making and editing them is the desktop's (Round 3A).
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
    mutationFn: ({
      item,
      on,
      at = null,
    }: {
      item: AchievementItem
      on: boolean
      at?: number | null
    }) => achievementIpc.tick(gameId, item.id, on, at),
    onSuccess: (fresh, { item, on }) => {
      client.setQueryData(['achievements', 'details', gameId], fresh)
      void client.invalidateQueries({ queryKey: ['library'] })
      void client.invalidateQueries({ queryKey: ['profile'] })
      // A changed date is not a new unlock.
      if (!on || item.state === 'unlocked') return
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
  const open = async (item: AchievementItem) => {
    if (tick.isPending || !data) return
    const secret = isConcealed(item)
    const unlocked = item.state === 'unlocked'
    const hand = byHandTag(item)
    const tickable = canTickItem(data, item)
    const answer = await tvModal.ask({
      icon: { glyph: '★', tone: unlocked ? 'ok' : 'info' },
      title: secret ? 'Hidden achievement' : item.name,
      body: [
        secret
          ? 'Its name and description are hidden until it is unlocked.'
          : item.description,
        `Rarity: ${rarityWords(item)}`,
        `Unlocked: ${unlockWords(item)}${hand ? ` · ${hand}` : ''}`,
      ]
        .filter(Boolean)
        .join('\n'),
      buttons: [
        { id: 'close', label: 'Close', safe: true },
        ...(tickable && unlocked
          ? [
              { id: 'date', label: 'Change date' },
              { id: 'off', label: 'Mark as locked', tone: 'danger' as const },
            ]
          : []),
        ...(tickable && !unlocked
          ? [{ id: 'on', label: 'Mark as unlocked', tone: 'primary' as const }]
          : []),
      ],
    })
    if (answer === 'on') tick.mutate({ item, on: true })
    else if (answer === 'off') tick.mutate({ item, on: false })
    else if (answer === 'date') {
      const when = await tvModal.pick({
        title: 'When did you unlock it?',
        options: [
          { id: '0', label: 'Today' },
          { id: '1', label: 'Yesterday' },
          { id: '7', label: 'A week ago' },
          { id: '30', label: 'A month ago' },
          { id: '365', label: 'A year ago' },
          {
            id: 'other',
            label: 'Another date',
            hint: 'Typing a date needs the desktop',
          },
        ],
      })
      if (when === 'other') couchIpcFree()
      else if (when !== null)
        tick.mutate({ item, on: true, at: daysAgo(Number(when)) })
    }
  }
  useAchievementReread(gameId, data, refresh.mutate)
  const drawn = useRowsDrawn(data?.items.length ?? 0)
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
        {shown.slice(0, drawn).map((item) => {
          const concealed = isConcealed(item)
          const unlocked = item.state === 'unlocked'
          const target = item.progressTarget
          const current = item.progressCurrent
          const byHand = byHandTag(item)
          return (
            <li
              key={item.id}
              className="tv-ach__item"
              data-state={item.state}
              tabIndex={0}
              onClick={() => void open(item)}
              onKeyDown={(event) => {
                // The controller's A clicks; a keyboard's Enter on a row does not by itself.
                if (event.key !== 'Enter') return
                event.preventDefault()
                void open(item)
              }}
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
