import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { Button } from '@/components/feedback/button'
import { ConfirmDialog } from '@/components/feedback/confirm-dialog'
import { tickToast } from '@/features/achievements/unlock-toasts'
import { toasts } from '@/features/feedback/toast-queue'
import { playSound } from '@/features/sound/engine'
import { AchievementIcon } from './achievement-icon'
import { AchievementDetailsDialog } from './achievement-details'
import { CustomEditor, CustomIcon, TickControl } from './custom-achievements'
import { useAchievementReread, useIconsArriving } from './achievement-reread'
import {
  achievementIpc,
  type AchievementDetails,
  type AchievementItem,
  type CustomAchievement,
} from '@/lib/achievement-ipc'
import { useIsStudio } from '@/features/appearance/appearance-context'
import { Icon } from '@/components/icons'
import { artMatchIpc } from '@/lib/art-match-ipc'
import { achievementFilesIpc } from '@/lib/achievement-files-ipc'
import { RPCS3_PROVIDER } from '@/lib/rpcs3-ipc'
import { TrophyListPicker } from './trophy-list-picker'
import { RA_PROVIDER, raMatchQuery } from '@/lib/ra-ipc'
import { RaMatchLine, RaMatchPicker } from './ra-match-picker'
import { ago } from '@/features/shell/shell-data'
import {
  FILTER_LABELS,
  byHandTag,
  canCreateCustom,
  canTickItem,
  countFilters,
  emptyReason,
  gradeCounts,
  filtersFor,
  formatPercent,
  isConcealed,
  isRare,
  matches,
  needsSteamKey,
  sorted,
  sortsFor,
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
 *
 * Round 3A: a game the person added can be tracked by hand, on Steam's official list ("Manual") or on
 * achievements they make themselves ("Custom"); both are marked and never shown as official unlocks.
 */
export function AchievementPanel({
  gameId,
  store,
  epicTitle,
  title,
}: {
  gameId: string
  /** The game's title, for "Change match…" searches. */
  title?: string | null
  /** An Epic game's title: "Search Epic's store ↗" opens a search for it in the browser. */
  epicTitle?: string | null
  /** The game's store, for the empty card ("Achievements for Epic Games Store games aren't available yet"). */
  store?: string | null
}) {
  const client = useQueryClient()
  const studio = useIsStudio()
  const navigate = useNavigate()
  const [filter, setFilter] = useState<Filter>('all')
  const [sort, setSort] = useState<Sort | null>(null)
  // The custom achievement being made (null) or changed; undefined while the editor is closed.
  const [editing, setEditing] = useState<CustomAchievement | null | undefined>()
  const [deleting, setDeleting] = useState<CustomAchievement | null>(null)
  // The achievement whose details are open, by id: what it shows follows the list.
  const [opened, setOpened] = useState<string | null>(null)
  const [menu, setMenu] = useState(false)
  const [picking, setPicking] = useState(false)
  const [raPicking, setRaPicking] = useState(false)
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
  // Its local setup saves the game but isn't recording achievements: the list says so, calmly.
  const notRecording = useQuery({
    queryKey: ['achievement-recording', gameId],
    queryFn: () => achievementFilesIpc.notRecording(gameId),
    retry: false,
  })
  const accept = (data: AchievementDetails) => {
    client.setQueryData(key, data)
    void client.invalidateQueries({ queryKey: ['achievements', 'details'] })
    void client.invalidateQueries({ queryKey: ['library'] })
    void client.invalidateQueries({ queryKey: ['profile'] })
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
  const tick = useMutation({
    mutationFn: (change: {
      item: AchievementItem
      unlocked: boolean
      at: number | null
    }) =>
      achievementIpc.tick(gameId, change.item.id, change.unlocked, change.at),
    onSuccess: (data, { item, unlocked }) => {
      accept(data)
      // A new tick is announced like an unlock, without a rarity title; a changed date is not.
      if (unlocked && item.state !== 'unlocked') {
        playSound('achievement')
        toasts.done(tickToast(item.name))
      }
    },
  })
  const removeCustom = useMutation({
    mutationFn: (id: string) => achievementIpc.deleteCustom(gameId, id),
    onSuccess: accept,
    onSettled: () => setDeleting(null),
  })
  const reorder = useMutation({
    mutationFn: (order: string[]) =>
      achievementIpc.reorderCustom(gameId, order),
    onSuccess: accept,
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
  const grades = gradeCounts(data.items)
  const counts = countFilters(data.items)
  const custom = data.mode === 'custom'
  const filters = filtersFor(data)
  const sorts = sortsFor(data)
  // Each mode has its own filters and sorts: one the new mode lacks falls back to its first.
  const shownFilter = filters.includes(filter) ? filter : 'all'
  const shownSort =
    sort && sorts.some(([id]) => id === sort) ? sort : sorts[0]![0]
  const visible = sorted(
    data.items.filter((item) => matches(item, shownFilter)),
    shownSort,
  )
  // The order can be changed only while it is what the list shows, whole.
  const movable = custom && shownSort === 'default' && shownFilter === 'all'
  const move = (id: string, by: -1 | 1) => {
    const order = data.customs.map((one) => one.id)
    const at = order.indexOf(id)
    const to = at + by
    if (at < 0 || to < 0 || to >= order.length) return
    order.splice(to, 0, order.splice(at, 1)[0]!)
    reorder.mutate(order)
  }
  const lastSync = data.sync?.lastSuccessAt ?? data.sync?.lastAttemptAt ?? null
  const mutationError =
    select.error ??
    refresh.error ??
    cancel.error ??
    correct.error ??
    tick.error ??
    removeCustom.error ??
    reorder.error
  const [source, sourceNote] = sourceWords(data)
  const reading = refresh.isPending || select.isPending
  // A PS3 game: the person can pick which RPCS3 trophy list is its (or none).
  const trophyPick = data.providers.some(
    (provider) => provider.id === RPCS3_PROVIDER,
  ) ? (
    <Button variant="ghost" onClick={() => setPicking((open) => !open)}>
      Choose trophy list…
    </Button>
  ) : null
  const picker = picking ? (
    <TrophyListPicker
      gameId={gameId}
      onDone={(next) => {
        setPicking(false)
        if (next) accept(next)
      }}
    />
  ) : null
  // An emulator game RetroAchievements has, once connected: the match, its reminder and "Change match…".
  const raConnected = data.providers.some(
    (provider) =>
      provider.id === RA_PROVIDER &&
      (provider.availability === 'available' ||
        provider.availability === 'degraded'),
  )
  const raLine =
    raConnected && !raPicking ? (
      <RaMatchLine gameId={gameId} onPick={() => setRaPicking(true)} />
    ) : null
  const raPicker = raPicking ? (
    <RaMatchPicker
      gameId={gameId}
      title={title ?? ''}
      onDone={(next) => {
        setRaPicking(false)
        void client.invalidateQueries({ queryKey: raMatchQuery(gameId) })
        if (next) accept(next)
      }}
    />
  ) : null
  // Ticks kept on another list of this game: never lost, never counted twice.
  const kept = data.otherTicks.length ? (
    <>
      {data.otherTicks.map((other) => (
        <p className="ach-note" key={`${other.name}-${other.providerId ?? ''}`}>
          You ticked {other.count} on the {other.name} list.{' '}
          {other.providerId ? (
            <button
              type="button"
              className="ach-link"
              disabled={select.isPending}
              onClick={() => select.mutate(other.providerId)}
            >
              View that list
            </button>
          ) : null}
        </p>
      ))}
    </>
  ) : null
  const epicSearch = epicTitle ? (
    <Button
      variant="ghost"
      onClick={() => void artMatchIpc.openEpicSearch(epicTitle)}
    >
      Search Epic’s store ↗
    </Button>
  ) : null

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
      {data.items.length &&
      data.mode !== 'manual' &&
      data.sync?.completeness === 'partial' ? (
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

  const editor =
    editing === undefined ? null : (
      <CustomEditor
        // Another achievement starts the form afresh.
        key={editing?.id ?? 'new'}
        gameId={gameId}
        editing={editing}
        onSaved={(saved) => {
          setEditing(undefined)
          accept(saved)
        }}
        onCancel={() => setEditing(undefined)}
      />
    )

  if (!data.items.length) {
    const reason = emptyReason(data, store)
    const askKey = needsSteamKey(data)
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
            {!reading && !editor && (askKey || canCreateCustom(data)) ? (
              <div className="ach-empty__actions">
                {askKey ? (
                  <Button
                    variant="primary"
                    onClick={() =>
                      void navigate({
                        to: '/settings',
                        search: { page: 'library' },
                      })
                    }
                  >
                    Open Settings
                  </Button>
                ) : null}
                {canCreateCustom(data) ? (
                  <Button variant="secondary" onClick={() => setEditing(null)}>
                    {askKey
                      ? 'Create custom achievements instead'
                      : 'Create custom achievements'}
                  </Button>
                ) : null}
              </div>
            ) : null}
          </div>
          {epicSearch}
          {trophyPick}
          {options}
        </div>
        {picker}
        {raPicker}
        {raLine}
        {kept}
        {editor}
        {/* The reason is in the card: a failed read says the same thing, so it is not said twice. */}
        {mutationError && errorMessage(mutationError) !== reason ? (
          <p role="alert" className="ach-warning ach-warning--error">
            {errorMessage(mutationError)}
          </p>
        ) : null}
      </section>
    )
  }

  const openItem = data.items.find((item) => item.id === opened) ?? null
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
          {summary.points ? (
            <div className="ach-stat">
              <dt>POINTS</dt>
              <dd className="ach-stat__v">
                {summary.points.unlocked}{' '}
                <small>/ {summary.points.total}</small>
              </dd>
              <dd className="ach-stat__s">
                {summary.points.hardcore
                  ? `${summary.points.hardcore} in hardcore`
                  : 'none in hardcore yet'}
              </dd>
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

      {grades.length ? (
        <dl className="ach-grades" aria-label="Trophies by grade">
          {grades.map((grade) => (
            <div
              key={grade.grade}
              className={`ach-grade ach-grade--${grade.grade}`}
            >
              <dt>{grade.grade.toUpperCase()}</dt>
              <dd>
                {grade.unlocked}/{grade.total}
              </dd>
            </div>
          ))}
        </dl>
      ) : null}

      <div className="ach-bar">
        <div
          className="ach-filters"
          role="group"
          aria-label="Achievement filters"
        >
          {filters.map((value) => (
            <button
              type="button"
              key={value}
              className="ach-chip"
              aria-pressed={shownFilter === value}
              onClick={() => setFilter(value)}
            >
              {FILTER_LABELS[value]} <i>{counts[value]}</i>
            </button>
          ))}
        </div>
        <label className="ach-sort">
          Sort
          <select
            value={shownSort}
            onChange={(event) => setSort(event.target.value as Sort)}
          >
            {sorts.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        {custom ? (
          <Button
            variant="secondary"
            disabled={editing === null}
            onClick={() => setEditing(null)}
          >
            New achievement
          </Button>
        ) : null}
        {epicSearch}
        {trophyPick}
        {options}
      </div>
      {picker}
      {raPicker}
      {notRecording.data === true &&
      data.canTick &&
      !custom &&
      summary.unlocked < summary.total ? (
        <p className="ach-note">
          This game&apos;s local setup isn&apos;t recording achievements right
          now. You can tick the ones you&apos;ve done by hand.
        </p>
      ) : null}
      {data.canTick ? <p className="ach-note">{data.message}</p> : null}
      {raLine}
      {kept}
      {editor}

      {visible.length ? (
        <ul className="ach-list" aria-label="Achievements">
          {visible.map((item, index) => (
            <AchievementRow
              key={item.id}
              item={item}
              rank={studio ? index + 1 : null}
              onOpen={() => setOpened(item.id)}
              badge={item.badge ?? data.providerBadge}
              local={data.canCorrect}
              correctionPending={correct.isPending}
              onTick={
                canTickItem(data, item)
                  ? (unlocked, at) => tick.mutate({ item, unlocked, at })
                  : undefined
              }
              busy={tick.isPending}
              manage={
                custom
                  ? {
                      onEdit: () =>
                        setEditing(
                          data.customs.find((one) => one.id === item.id),
                        ),
                      onDelete: () =>
                        setDeleting(
                          data.customs.find((one) => one.id === item.id) ??
                            null,
                        ),
                      onMove:
                        movable && !reorder.isPending
                          ? (by) => move(item.id, by)
                          : undefined,
                      first: index === 0,
                      last: index === visible.length - 1,
                    }
                  : undefined
              }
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

      <AchievementDetailsDialog
        item={openItem}
        busy={tick.isPending}
        onTick={
          openItem && canTickItem(data, openItem)
            ? (unlocked, at) => tick.mutate({ item: openItem, unlocked, at })
            : undefined
        }
        onClose={() => setOpened(null)}
      />
      <ConfirmDialog
        open={deleting !== null}
        title={`Delete “${deleting?.name ?? ''}”?`}
        description={
          deleting?.unlockedAt
            ? 'The achievement and its unlock date are removed from this game.'
            : 'The achievement is removed from this game.'
        }
        confirmLabel="Delete"
        tone="danger"
        busy={removeCustom.isPending}
        busyLabel="Deleting…"
        onConfirm={() => deleting && removeCustom.mutate(deleting.id)}
        onCancel={() => setDeleting(null)}
      />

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
  onOpen,
  badge,
  rank,
  local,
  correctionPending,
  onCorrect,
  onTick,
  busy,
  manage,
}: {
  item: AchievementItem
  /** Opens its details: anywhere on the row but its own controls. */
  onOpen: () => void
  /** The list's source tag (STEAM, RA, RPCS3), on rows its source unlocked. */
  badge: string | null
  /** Studio numbers its rows like tracks (ST5). */
  rank: number | null
  local: boolean
  correctionPending: boolean
  onCorrect: (unlocked: boolean) => void
  /** Ticking by hand, for one the person tracks themselves. */
  onTick?: (unlocked: boolean, at: number | null) => void
  busy: boolean
  /** Their own achievement: change, delete, move. */
  manage?: {
    onEdit: () => void
    onDelete: () => void
    onMove?: (by: -1 | 1) => void
    first: boolean
    last: boolean
  }
}) {
  const byHand = byHandTag(item)
  const concealed = isConcealed(item)
  const unlocked = item.state === 'unlocked'
  const icon = unlocked ? item.iconPath : (item.iconLockedPath ?? item.iconPath)
  const hasProgress =
    !unlocked &&
    item.progressCurrent !== null &&
    item.progressTarget !== null &&
    item.progressTarget > 0
  return (
    // The name is the button for the keyboard; the mouse can use the whole row.
    <li
      className={`ach-row ach-row--${item.state}`}
      onClick={(event) => {
        if (!(event.target as Element).closest('button, input, label, a'))
          onOpen()
      }}
    >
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
      ) : item.evidenceKind === 'custom' ? (
        <CustomIcon item={item} locked={!unlocked} />
      ) : (
        <AchievementIcon
          path={icon}
          alt=""
          className={unlocked ? 'ach-icon' : 'ach-icon ach-icon--locked'}
        />
      )}
      <div className="ach-row__text">
        <div className="ach-row__name">
          <button type="button" className="ach-row__open" onClick={onOpen}>
            <strong>{concealed ? 'Hidden achievement' : item.name}</strong>
          </button>
          {item.grade ? (
            <span className={`ach-tag ach-tag--grade ach-tag--${item.grade}`}>
              {item.grade.toUpperCase()}
            </span>
          ) : null}
          {isRare(item) ? <span className="ach-tag">RARE</span> : null}
          {byHand ? (
            <span className="ach-tag ach-tag--plain ach-tag--source">
              {byHand}
            </span>
          ) : unlocked && badge ? (
            <span className="ach-tag ach-tag--plain ach-tag--source">
              {item.points ? `${badge} · ${item.points} pts` : badge}
            </span>
          ) : item.points ? (
            <span className="ach-tag ach-tag--plain">{item.points} pts</span>
          ) : null}
          {item.hardcoreUnlockedAt ? (
            <span className="ach-tag ach-tag--source">HARDCORE</span>
          ) : null}
          {item.userCorrected ? (
            <span className="ach-tag ach-tag--plain">User corrected</span>
          ) : null}
        </div>
        <p>
          {concealed
            ? manage
              ? 'Hidden until you unlock it'
              : 'Keep playing to reveal it'
            : (item.description ?? (manage ? '' : 'No description provided.'))}
        </p>
        {manage ? (
          <span className="ach-manage">
            <button type="button" className="ach-link" onClick={manage.onEdit}>
              Edit
            </button>
            <button
              type="button"
              className="ach-link"
              onClick={manage.onDelete}
            >
              Delete
            </button>
            {manage.onMove ? (
              <>
                <button
                  type="button"
                  className="ach-move"
                  aria-label={`Move ${item.name} up`}
                  disabled={manage.first}
                  onClick={() => manage.onMove!(-1)}
                >
                  ↑
                </button>
                <button
                  type="button"
                  className="ach-move"
                  aria-label={`Move ${item.name} down`}
                  disabled={manage.last}
                  onClick={() => manage.onMove!(1)}
                >
                  ↓
                </button>
              </>
            ) : null}
          </span>
        ) : null}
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
        {onTick ? (
          <TickControl item={item} busy={busy} onTick={onTick} />
        ) : unlocked ? (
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
