import { useEffect, useRef, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useIsStudio } from '@/features/appearance/appearance-context'
import { Button } from '@/components/feedback/button'
import {
  sourceIpc,
  type LibraryCounts,
  type SourceDescriptor,
  type SourceScanStatus,
} from '@/lib/ipc'
import { scanFinished } from '@/features/motion/pack-2'
import { ago } from '@/features/shell/shell-data'
import { gamesOf } from '@/components/library/game-text'
import { useSourceDescriptors } from './library-data'
import '@/components/library/library.css'

/** Skeletons in the final layout, only after 150 ms so fast loads never flash (Batch C). */
export function LibrarySkeleton({ layout }: { layout: 'grid' | 'list' }) {
  const [shown, setShown] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), 150)
    return () => clearTimeout(timer)
  }, [])
  return (
    <div
      className={`sh-skeleton sh-skeleton--${layout}`}
      role="status"
      aria-label="Loading library"
    >
      {shown
        ? Array.from({ length: layout === 'grid' ? 12 : 8 }, (_, index) => (
            <div className="sh-skeleton__item" key={index} aria-hidden="true">
              <div className="sh-skeleton__art" />
              <div className="sh-skeleton__line" />
              <div className="sh-skeleton__line sh-skeleton__line--short" />
            </div>
          ))
        : null}
    </div>
  )
}

function canScan(source: SourceDescriptor) {
  return (
    source.libraryScan &&
    (source.availability === 'available' || source.availability === 'degraded')
  )
}

/** Empty · no games yet: what is missing, and one next step. */
export function FirstRunEmpty() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const sources = useSourceDescriptors()
  const scannable = (sources.data ?? []).filter(canScan)
  const scan = useMutation({
    mutationFn: () =>
      Promise.allSettled(
        scannable.map((source) => sourceIpc.start(source.sourceInstanceId)),
      ),
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: ['sources', 'scan-statuses'] }),
  })
  return (
    <section
      className="sh-state-pane sh-empty"
      aria-labelledby="sh-empty-title"
    >
      <h2 id="sh-empty-title">No games yet</h2>
      <p>
        SHADOW HUB looks for games from the stores installed on this PC.
        Everything stays on this PC unless you turn on Cloud.
      </p>
      {sources.data?.length ? (
        <ul className="sh-store-chips" aria-label="Stores on this PC">
          {sources.data.map((source) => (
            <li key={source.sourceInstanceId} className="sh-store-chip">
              {canScan(source) ? (
                <>
                  <span className="sh-store-chip__dot" aria-hidden="true" />
                  {source.displayName} found
                </>
              ) : (
                <span className="sh-store-chip__off">
                  {source.displayName}{' '}
                  {source.availability === 'requiresConfiguration'
                    ? 'needs setting up'
                    : 'not installed'}
                </span>
              )}
            </li>
          ))}
        </ul>
      ) : null}
      <div className="sh-state-pane__actions">
        {scannable.length ? (
          <Button
            variant="primary"
            className="sh-btn--lg"
            busy={scan.isPending}
            busyLabel="Starting scan…"
            onClick={() => scan.mutate()}
          >
            Scan this PC
          </Button>
        ) : null}
        <Button
          variant="ghost"
          className="sh-btn--lg"
          onClick={() =>
            void navigate({ to: '/settings', search: { page: 'library' } })
          }
        >
          Add a game folder
        </Button>
      </div>
    </section>
  )
}

/** A list or search that hides everything says so and offers the way back. */
export function FilterEmpty({
  title,
  search,
  installedOnly,
  unfilteredTotal,
  onShowAll,
  onClearSearch,
}: {
  title: string
  search: string
  installedOnly: boolean
  unfilteredTotal: number
  onShowAll: () => void
  onClearSearch: () => void
}) {
  const term = search.trim()
  const navigate = useNavigate()
  const studio = useIsStudio()
  const hiddenByToggle = installedOnly && unfilteredTotal > 0
  // Studio's card (ST14) says "Nothing matches" and offers the Store's search.
  const toStore = studio && !!term && !hiddenByToggle
  const heading = hiddenByToggle
    ? term
      ? `No installed games match “${term}”`
      : `No installed games in ${title}`
    : term
      ? `${toStore ? 'Nothing matches' : 'No games match'} “${term}”`
      : `Nothing in ${title} yet`
  const why = hiddenByToggle
    ? `${unfilteredTotal.toLocaleString()} ${unfilteredTotal === 1 ? 'game matches' : 'games match'} in ${title}.`
    : term
      ? toStore
        ? 'Check the spelling, or search the Store instead.'
        : 'Check the spelling, or try part of the name.'
      : 'Games you add to this list show here.'
  return (
    <div className="sh-state-pane sh-filter-empty" role="status">
      <div className="sh-filter-empty__text">
        <strong>{heading}</strong>
        <span className="sh-why">{why}</span>
      </div>
      {hiddenByToggle ? (
        <Button variant="ghost" onClick={onShowAll}>
          Show all games
        </Button>
      ) : null}
      {toStore ? (
        <Button
          variant="secondary"
          onClick={() =>
            void navigate({ to: '/discover/$page', params: { page: 'store' } })
          }
        >
          Search the Store
        </Button>
      ) : null}
      {term ? (
        <Button
          variant={toStore ? 'ghost' : 'secondary'}
          onClick={onClearSearch}
        >
          Clear search
        </Button>
      ) : null}
    </div>
  )
}

/** Error · inside the store view: problems colour only on the row that broke; games stay. */
export function StoreProblems({
  statuses,
  names,
  counts,
}: {
  statuses: SourceScanStatus[]
  names: Map<string, string>
  counts?: LibraryCounts
}) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const retry = useMutation({
    mutationFn: (sourceInstanceId: string) => sourceIpc.start(sourceInstanceId),
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: ['sources', 'scan-statuses'] }),
  })
  return (
    <>
      {statuses.map((status) => {
        const name = names.get(status.sourceInstanceId)
        const kept = counts?.sources.find(
          (source) => source.sourceInstanceId === status.sourceInstanceId,
        )?.count
        return (
          <div
            className="sh-problem-row"
            role="status"
            key={status.sourceInstanceId}
          >
            <span className="sh-problem-row__dot" aria-hidden="true" />
            <span>
              <b>
                {!name
                  ? 'A store couldn’t be refreshed.'
                  : status.state === 'partial'
                    ? `Some ${gamesOf(name)} couldn’t be read.`
                    : `${gamesOf(name, true)} couldn’t be refreshed.`}
              </b>{' '}
              {kept
                ? `Showing the ${kept.toLocaleString()} ${kept === 1 ? 'game' : 'games'} from the last scan${status.lastCompletedAt ? `, ${ago(status.lastCompletedAt)}` : ''}.`
                : 'The last scan’s games stay.'}
            </span>
            <span className="sh-problem-row__actions">
              <Button
                variant="ghost"
                onClick={() =>
                  void navigate({
                    to: '/settings',
                    search: { page: 'library' },
                  })
                }
              >
                Details
              </Button>
              <Button
                variant="secondary"
                busy={
                  retry.isPending && retry.variables === status.sourceInstanceId
                }
                busyLabel="Retrying…"
                onClick={() => retry.mutate(status.sourceInstanceId)}
              >
                Retry
              </Button>
            </span>
          </div>
        )
      })}
    </>
  )
}

/** Loading · scanning stores: each store on its own line, in words; never blocks the library. */
export function ScanProgress({
  statuses,
  names,
  counts,
}: {
  statuses: SourceScanStatus[]
  names: Map<string, string>
  counts?: LibraryCounts
}) {
  const done = statuses.filter(
    (status) => status.state !== 'queued' && status.state !== 'running',
  ).length
  const found = counts?.all
  return (
    <section className="sh-state-pane sh-scan" aria-label="Scanning stores">
      {statuses.map((status) => {
        const name = names.get(status.sourceInstanceId) ?? 'A store'
        const count = counts?.sources.find(
          (source) => source.sourceInstanceId === status.sourceInstanceId,
        )?.count
        return (
          <div
            className={`sh-scan__row sh-scan__row--${status.state}`}
            key={status.sourceInstanceId}
          >
            {status.state === 'running' ? (
              <span className="sh-spinner" aria-hidden="true" />
            ) : (
              <span className="sh-scan__dot" aria-hidden="true" />
            )}
            {name}
            <span className="sh-why">
              {status.state === 'running'
                ? `Scanning… ${status.committedObservations.toLocaleString()} so far`
                : status.state === 'queued'
                  ? 'Waiting'
                  : status.state === 'failed'
                    ? 'Couldn’t read'
                    : `${(count ?? 0).toLocaleString()} ${count === 1 ? 'game' : 'games'}`}
            </span>
          </div>
        )
      })}
      <div
        className="sh-scan__bar"
        role="progressbar"
        aria-label="Stores scanned"
        aria-valuemin={0}
        aria-valuemax={statuses.length}
        aria-valuenow={done}
      >
        <div
          style={{
            width: `${Math.round((done / Math.max(1, statuses.length)) * 100)}%`,
          }}
        />
      </div>
      <p className="sh-why">
        {found === undefined
          ? 'Games appear as they are found.'
          : `${found.toLocaleString()} ${found === 1 ? 'game' : 'games'} found so far. You can browse them while the scan finishes.`}
      </p>
    </section>
  )
}

/**
 * D66 (24): when a scan has finished and found something, the busy state ends in a check and
 * "+N games" for a few seconds. (While it scans, the rows' spinners turn; nothing turns at rest.)
 */
export function ScanDone({ added }: { added: number }) {
  const check = useRef<SVGPathElement>(null)
  const label = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    scanFinished({ arrow: null, check: check.current, added: label.current })
  }, [])
  return (
    <p className="sh-scan-done" role="status">
      <svg
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path ref={check} d="M6 12.5l4 4 8-9" />
      </svg>
      Scan finished
      <span className="sh-scan-done__added" ref={label}>
        {`+${added.toLocaleString()} ${added === 1 ? 'game' : 'games'}`}
      </span>
    </p>
  )
}
