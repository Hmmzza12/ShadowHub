import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Icon } from '@/components/icons'
import { focusables } from '@/features/controller/spatial'
import { scaleIn } from '@/features/motion/moments'
import { librarySelection } from '@/features/library/selection'
import { playSound } from '@/features/sound/engine'
import { TvHints } from '@/features/tv/tv-hints'
import { LIBRARY_COUNTS_QUERY_KEY } from '@/lib/collections-ipc'
import type { LibraryItem } from '@/lib/ipc'
import { metadataIpc } from '@/lib/metadata-ipc'
import {
  progressIpc,
  scoreText,
  scoreWord,
  type Progress,
  type ProgressInput,
} from '@/lib/progress-ipc'
import './rate-sheet.css'

type Status = 'backlog' | 'playing' | 'completed' | 'dropped'
type Beat = NonNullable<Progress['beatenAs']>

const STATUSES: readonly (readonly [Status, string, string])[] = [
  ['backlog', 'Want to play', 'M6 3h12v18l-6-4-6 4z'],
  ['playing', 'Playing', 'M8 5v14l11-7z'],
  ['completed', 'Beaten', 'M5 12l4 4 10-10'],
  ['dropped', 'Dropped', 'M6 6l12 12M18 6L6 18'],
]
const BEATS: readonly (readonly [Beat, string, string])[] = [
  ['story', 'Story', 'Main story done'],
  ['story_sides', 'Story + sides', 'Most side content'],
  ['full', '100%', 'Everything'],
]
const SUBS = [
  ['ratingStory', 'Story'],
  ['ratingGameplay', 'Gameplay'],
  ['ratingLevelDesign', 'Level design'],
  ['ratingSideQuests', 'Side quests'],
] as const
type SubKey = (typeof SUBS)[number][0]

/**
 * A score control: a row of ten blocks, one point each. One focusable slider: the arrow keys (and the D-pad in
 * Shadow Mode) move it by a half point, a click sets the block (a second click on the same block takes half a point
 * off), Delete takes the score away.
 */
function Scale({
  label,
  value,
  onChange,
  small,
}: {
  label: string
  value: number | null
  onChange: (halves: number | null) => void
  small?: boolean
}) {
  const box = useRef<HTMLDivElement>(null)
  const latest = useRef({ value, onChange })
  useEffect(() => {
    latest.current = { value, onChange }
  })
  const set = (next: number | null) => {
    if (next === latest.current.value) return
    latest.current.onChange(next)
    if (next !== null) playSound('scoreTick', { score: next / 2 })
  }
  // Shadow Mode: Left and Right change the score; A takes it away (from the details), Up and Down leave.
  useEffect(() => {
    const element = box.current
    if (!element) return
    const onDirection = (event: Event) => {
      const direction = (event as CustomEvent<string>).detail
      if (direction !== 'left' && direction !== 'right') return
      event.preventDefault()
      const now = latest.current.value ?? 0
      set(Math.min(20, Math.max(0, now + (direction === 'right' ? 1 : -1))))
    }
    element.addEventListener('tv-direction', onDirection)
    return () => element.removeEventListener('tv-direction', onDirection)
  }, [])
  const key = (event: KeyboardEvent) => {
    const now = value ?? 0
    if (event.key === 'ArrowRight' || event.key === 'ArrowUp')
      set(Math.min(20, now + 1))
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowDown')
      set(Math.max(0, now - 1))
    else if (event.key === 'Home') set(0)
    else if (event.key === 'End') set(20)
    else if (event.key === 'Delete' || event.key === 'Backspace') set(null)
    else return
    event.preventDefault()
  }
  return (
    <div
      ref={box}
      className={
        small ? 'sh-rate__scale sh-rate__scale--small' : 'sh-rate__scale'
      }
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={10}
      aria-valuenow={value === null ? undefined : value / 2}
      aria-valuetext={value === null ? 'Not rated' : scoreText(value)}
      onKeyDown={key}
    >
      {Array.from({ length: 10 }, (_, index) => {
        const full = value !== null && value >= (index + 1) * 2
        const half = value !== null && value === index * 2 + 1
        return (
          <span
            key={index}
            className="sh-rate__block"
            data-full={full || undefined}
            data-half={half || undefined}
            onClick={() => {
              const whole = (index + 1) * 2
              set(value === whole ? whole - 1 : whole)
            }}
          >
            {index + 1}
          </span>
        )
      })}
    </div>
  )
}

function Sheet({
  game,
  progress,
  status: first,
  revision,
  collection,
  tv,
  onClose,
}: {
  game: LibraryItem
  progress: Progress
  status: Status | null
  revision: number
  collection: {
    favorite: boolean
    hidden: boolean
    updatedAt: number
  }
  tv: boolean
  onClose: () => void
}) {
  const client = useQueryClient()
  const dialog = useRef<HTMLDialogElement>(null)
  const opener = useRef<Element | null>(null)
  const [status, setStatus] = useState<Status | null>(first)
  const [beat, setBeat] = useState<Beat | null>(progress.beatenAs)
  const [completion, setCompletion] = useState(progress.completionPct ?? 0)
  const [rating, setRating] = useState<number | null>(progress.rating)
  const [subs, setSubs] = useState<Record<SubKey, number | null>>({
    ratingStory: progress.ratingStory,
    ratingGameplay: progress.ratingGameplay,
    ratingLevelDesign: progress.ratingLevelDesign,
    ratingSideQuests: progress.ratingSideQuests,
  })
  const beaten = status === 'completed'
  // Achievements at 100%: the sheet suggests "100%".
  const allAchievements =
    (game.achievementTotal ?? 0) > 0 &&
    game.achievementUnlocked === game.achievementTotal

  useLayoutEffect(() => {
    const element = dialog.current
    if (!element) return
    opener.current = document.activeElement
    if (!element.open) {
      if (tv) element.show()
      else element.showModal()
    }
    element
      .querySelector<HTMLElement>('[data-safe-choice]')
      ?.focus({ preventScroll: true })
    if (!tv) void scaleIn(element)
    return () => {
      if (element.open) element.close()
      if (opener.current instanceof HTMLElement && opener.current.isConnected)
        opener.current.focus()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once, when the sheet opens
  }, [])

  const save = useMutation({
    mutationFn: async () => {
      const input: ProgressInput = {
        dropped: status === 'dropped',
        beaten,
        beatenAs: beaten ? (beat ?? 'unknown') : null,
        completionPct: status ? completion : null,
        rating,
        ratingStory: subs.ratingStory,
        ratingGameplay: subs.ratingGameplay,
        ratingLevelDesign: subs.ratingLevelDesign,
        ratingSideQuests: subs.ratingSideQuests,
      }
      const entryStatus = status === 'dropped' ? null : status
      if (entryStatus !== first && !(first === 'dropped' && !entryStatus))
        await metadataIpc.collection(
          {
            gameId: game.id,
            favorite: collection.favorite,
            hidden: collection.hidden,
            status: entryStatus,
            updatedAt: collection.updatedAt,
          },
          revision,
        )
      await progressIpc.save(game.id, input)
    },
    onSuccess: () => {
      playSound(beaten ? 'beaten' : 'ratingSaved')
      librarySelection.acted(game.id)
      void client.invalidateQueries({ queryKey: ['metadata'] })
      void client.invalidateQueries({ queryKey: ['library'] })
      void client.invalidateQueries({ queryKey: ['profile'] })
      void client.invalidateQueries({ queryKey: LIBRARY_COUNTS_QUERY_KEY })
      onClose()
    },
  })
  const clear = useMutation({
    mutationFn: async () => {
      await progressIpc.clear(game.id)
      if (first && first !== 'dropped')
        await metadataIpc.collection(
          {
            gameId: game.id,
            favorite: collection.favorite,
            hidden: collection.hidden,
            status: null,
            updatedAt: collection.updatedAt,
          },
          revision,
        )
    },
    onSuccess: () => {
      librarySelection.acted(game.id)
      void client.invalidateQueries({ queryKey: ['metadata'] })
      void client.invalidateQueries({ queryKey: ['library'] })
      void client.invalidateQueries({ queryKey: ['profile'] })
      void client.invalidateQueries({ queryKey: LIBRARY_COUNTS_QUERY_KEY })
      onClose()
    },
  })
  const busy = save.isPending || clear.isPending

  const tab = (event: KeyboardEvent<HTMLDialogElement>) => {
    if (event.key !== 'Tab' || event.defaultPrevented) return
    const items = focusables(event.currentTarget)
    if (items.length === 0) return
    const index = items.indexOf(document.activeElement as HTMLElement)
    if (event.shiftKey && index <= 0) {
      event.preventDefault()
      items.at(-1)!.focus()
    } else if (!event.shiftKey && index === items.length - 1) {
      event.preventDefault()
      items[0]!.focus()
    }
  }

  const frame = (
    <dialog
      ref={dialog}
      className={tv ? 'sh-rate sh-rate--tv' : 'sh-rate'}
      aria-label={`Rate ${game.title}`}
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
      onKeyDown={tab}
    >
      <h3>{game.title}</h3>
      <p className="sh-rate__sub">Your rating and progress stay on this PC.</p>
      <section className="sh-rate__grp" aria-label="Status">
        <div className="sh-rate__cap">STATUS</div>
        <div className="sh-rate__stat" role="radiogroup" aria-label="Status">
          {STATUSES.map(([id, label, path]) => (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={status === id}
              data-safe-choice={
                status === id || (!status && id === 'backlog') || undefined
              }
              onClick={() => {
                setStatus(status === id ? null : id)
                playSound('select')
              }}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d={path} />
              </svg>
              {label}
            </button>
          ))}
        </div>
      </section>
      {beaten ? (
        <section className="sh-rate__grp" aria-label="How did you beat it?">
          <div className="sh-rate__cap">HOW DID YOU BEAT IT?</div>
          <div
            className="sh-rate__beat"
            role="radiogroup"
            aria-label="Beaten as"
          >
            {BEATS.map(([id, label, note]) => (
              <button
                key={id}
                type="button"
                role="radio"
                aria-checked={beat === id}
                onClick={() => {
                  setBeat(id)
                  if (id === 'full') setCompletion(100)
                }}
              >
                <b>{label}</b>
                <span>{note}</span>
              </button>
            ))}
          </div>
          {allAchievements && beat !== 'full' ? (
            <button
              type="button"
              className="sh-rate__suggest"
              onClick={() => {
                setBeat('full')
                setCompletion(100)
              }}
            >
              Your achievements are at 100%. Mark it as 100%
            </button>
          ) : null}
          <div className="sh-rate__comp">
            <span>Completion</span>
            <input
              type="range"
              min={0}
              max={100}
              step={5}
              value={completion}
              aria-label="Completion"
              onChange={(event) => setCompletion(Number(event.target.value))}
              onKeyDown={(event) => {
                // Shadow Mode's own keys are handled by the layout; nothing else to do here.
                event.stopPropagation()
              }}
            />
            <b>{completion}%</b>
          </div>
        </section>
      ) : null}
      <section className="sh-rate__grp" aria-label="Overall">
        <div className="sh-rate__cap">
          OVERALL ·{' '}
          {tv ? 'LEFT AND RIGHT CHANGE IT' : 'CLICK AGAIN FOR A HALF POINT'}
        </div>
        <Scale label="Overall score" value={rating} onChange={setRating} />
        <div className="sh-rate__overall">
          <b>{scoreText(rating)}</b>
          <span>/ 10</span>
          <span className="sh-rate__word">{scoreWord(rating)}</span>
        </div>
      </section>
      <section className="sh-rate__grp" aria-label="Details">
        <div className="sh-rate__cap">DETAILS · OPTIONAL</div>
        {SUBS.map(([key, label]) => (
          <div className="sh-rate__sub-row" key={key}>
            <span>{label}</span>
            <Scale
              small
              label={`${label} score`}
              value={subs[key]}
              onChange={(next) => setSubs((now) => ({ ...now, [key]: next }))}
            />
            <b>{scoreText(subs[key])}</b>
          </div>
        ))}
      </section>
      {save.isError || clear.isError ? (
        <p role="alert" className="sh-rate__error">
          That could not be saved. Try again.
        </p>
      ) : null}
      <div className="sh-rate__foot">
        <button
          type="button"
          className="sh-rate__btn"
          disabled={busy}
          onClick={() => clear.mutate()}
        >
          Clear
        </button>
        <button type="button" className="sh-rate__btn" onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className="sh-rate__btn sh-rate__btn--primary"
          disabled={busy}
          onClick={() => save.mutate()}
        >
          <Icon name="check" size={16} aria-hidden="true" />
          Save
        </button>
      </div>
      {tv ? (
        <div className="sh-rate__hints">
          <TvHints
            hints={[
              { action: 'confirm', label: 'Select' },
              { action: 'back', label: 'Cancel' },
            ]}
          />
        </div>
      ) : null}
      <button
        type="button"
        hidden
        data-couch-back
        tabIndex={-1}
        onClick={onClose}
      >
        Cancel
      </button>
    </dialog>
  )
  return tv ? (
    <>
      <div className="sh-rate-scrim" aria-hidden="true" />
      {frame}
    </>
  ) : (
    frame
  )
}

/** The Rate & progress sheet (design 02): status, how it was beaten, an overall score and optional details. */
export function RateSheet({
  game,
  tv = false,
  onClose,
}: {
  game: LibraryItem
  tv?: boolean
  onClose: () => void
}) {
  const progress = useQuery({
    queryKey: ['progress', game.id],
    queryFn: () => progressIpc.get(game.id),
    retry: false,
    gcTime: 0,
  })
  const details = useQuery({
    queryKey: ['metadata', 'details', game.id],
    queryFn: () => metadataIpc.details(game.id),
    retry: false,
    gcTime: 0,
  })
  if (!progress.data || !details.data) return null
  const entry = details.data.collection
  const status: Status | null = progress.data.dropped
    ? 'dropped'
    : ((entry?.status as Status | null | undefined) ?? null)
  return (
    <Sheet
      game={game}
      progress={progress.data}
      status={status === ('wanted' as string) ? 'backlog' : status}
      revision={details.data.revision}
      collection={{
        favorite: entry?.favorite ?? false,
        hidden: entry?.hidden ?? false,
        updatedAt: entry?.updatedAt ?? 0,
      }}
      tv={tv}
      onClose={onClose}
    />
  )
}
