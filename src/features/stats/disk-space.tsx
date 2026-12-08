import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Button } from '@/components/feedback/button'
import { ConfirmDialog } from '@/components/feedback/confirm-dialog'
import { CachedArtwork } from '@/features/library/cached-artwork'
import { ago } from '@/features/shell/shell-data'
import { playIpc } from '@/lib/ipc'
import {
  bytesText,
  statsIpc,
  type DiskDrive,
  type DiskGame,
} from '@/lib/stats-ipc'
import './stats.css'

const SHOWN = 12

function DriveCard({ drive }: { drive: DiskDrive }) {
  const total = drive.totalBytes
  const free = drive.freeBytes
  const other =
    total !== null && free !== null
      ? Math.max(0, total - free - drive.gamesBytes)
      : null
  const part = (bytes: number) => (total ? `${(bytes / total) * 100}%` : '0%')
  return (
    <li className="sh-disk__drive">
      <div className="sh-disk__drivehead">
        <b>{drive.drive}</b>
        <span>
          {total !== null && free !== null
            ? `${bytesText(total)} · ${bytesText(free)} free`
            : 'Size not available'}
        </span>
      </div>
      {total ? (
        <div
          className="sh-disk__bar"
          role="img"
          aria-label={`${drive.drive} usage`}
        >
          <i
            className="sh-disk__games"
            style={{ width: part(drive.gamesBytes) }}
          />
          <i className="sh-disk__other" style={{ width: part(other ?? 0) }} />
        </div>
      ) : null}
      <p className="sh-disk__legend">
        <span>
          <i className="sh-disk__games" aria-hidden="true" /> Games{' '}
          {bytesText(drive.gamesBytes)}
        </span>
        {other !== null ? (
          <span>
            <i className="sh-disk__other" aria-hidden="true" /> Everything else{' '}
            {bytesText(other)}
          </span>
        ) : null}
      </p>
    </li>
  )
}

function Row({ game, now }: { game: DiskGame; now: number }) {
  const [notice, setNotice] = useState<string | null>(null)
  const choices = useQuery({
    queryKey: ['handoff', 'uninstall', game.gameId],
    queryFn: () => playIpc.handoffChoices(game.gameId, 'uninstall'),
    retry: false,
  })
  const via = choices.data?.find((choice) => choice.available)
  return (
    <li className="sh-disk__row">
      <span className="sh-disk__cover" aria-hidden="true">
        {game.coverId ? (
          <CachedArtwork
            id={game.coverId}
            alt=""
            className="sh-disk__cover-image"
            fallback={null}
          />
        ) : null}
      </span>
      <span className="sh-disk__name">
        <b>{game.title}</b>
        <span>
          {game.drive ?? 'Other'} ·{' '}
          {game.lastPlayedAt
            ? `Played ${ago(game.lastPlayedAt, now)}`
            : 'Never played'}
        </span>
      </span>
      <span className="sh-disk__size">{bytesText(game.bytes)}</span>
      <span className="sh-disk__action">
        {via ? (
          <Button
            variant="secondary"
            onClick={() =>
              void playIpc
                .handoff(game.gameId, via.associationId, 'uninstall')
                .then(() => setNotice(null))
                .catch((cause: unknown) =>
                  setNotice(
                    typeof cause === 'string'
                      ? cause
                      : 'The store could not be opened.',
                  ),
                )
            }
          >
            Uninstall in {via.label} ↗
          </Button>
        ) : (
          <span className="sh-disk__none">Uninstall from its own store</span>
        )}
        {notice ? <span role="status">{notice}</span> : null}
      </span>
    </li>
  )
}

/** The picture cache: its size, and "Clear picture cache" (asks first; covers come back by themselves). */
function PictureCache() {
  const client = useQueryClient()
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<string | null>(null)
  const usage = useQuery({
    queryKey: ['pictures', 'usage'],
    queryFn: statsIpc.pictures,
    retry: false,
    staleTime: 30_000,
  })
  const view = usage.data
  if (!view) return null
  const clear = () => {
    setBusy(true)
    statsIpc
      .clearPictures()
      .then((cleared) => {
        setResult(
          cleared.pictures === 0
            ? 'There was nothing to clear.'
            : `Cleared ${cleared.pictures.toLocaleString()} ${cleared.pictures === 1 ? 'picture' : 'pictures'} (${bytesText(cleared.bytes)}). Covers and artwork are coming back.`,
        )
        void client.invalidateQueries({ queryKey: ['pictures'] })
        void client.invalidateQueries({ queryKey: ['artwork'] })
        void client.invalidateQueries({ queryKey: ['library'] })
      })
      .catch((cause: unknown) =>
        setResult(
          typeof cause === 'string'
            ? cause
            : 'The picture cache could not be cleared.',
        ),
      )
      .finally(() => {
        setBusy(false)
        setAsking(false)
      })
  }
  return (
    <div className="sh-disk__own sh-disk__pictures">
      <b>Pictures</b>
      <span>
        {bytesText(view.bytes)} · {view.pictures.toLocaleString()}{' '}
        {view.pictures === 1 ? 'picture' : 'pictures'}: covers, backgrounds and
        achievement icons
      </span>
      {view.keptPictures > 0 ? (
        <span>
          {view.keptPictures.toLocaleString()} of them{' '}
          {view.keptPictures === 1 ? 'is' : 'are'} your own (
          {bytesText(view.keptBytes)}) and stay when you clear.
        </span>
      ) : null}
      <span className="sh-disk__action">
        <Button variant="secondary" onClick={() => setAsking(true)}>
          Clear picture cache
        </Button>
      </span>
      {result ? <span role="status">{result}</span> : null}
      <ConfirmDialog
        open={asking}
        title="Clear the picture cache?"
        description="Covers, backgrounds and achievement icons are removed from this PC and downloaded again by themselves. Your own images stay. Nothing is lost."
        confirmLabel="Clear pictures"
        busy={busy}
        busyLabel="Clearing…"
        onConfirm={clear}
        onCancel={() => setAsking(false)}
      />
    </div>
  )
}

/** Settings › Disk space (C5): what installed games take, per drive, and SHADOW HUB's own files. */
export function DiskSpace() {
  const [all, setAll] = useState(false)
  const disk = useQuery({
    queryKey: ['stats', 'disk'],
    queryFn: () => statsIpc.disk(false),
    retry: false,
    staleTime: 60_000,
  })
  const view = disk.data
  const [now] = useState(() => Date.now())
  const games = view ? (all ? view.games : view.games.slice(0, SHOWN)) : []
  return (
    <section className="sh-disk" aria-labelledby="disk-title">
      <h2 id="disk-title" className="sr-only">
        Disk space
      </h2>
      {disk.isPending ? (
        <p role="status" aria-busy="true">
          Measuring your installed games…
        </p>
      ) : null}
      {disk.isError ? (
        <div className="sh-alert sh-alert--problem" role="alert">
          <span>
            <b>Disk space couldn’t be read.</b> Nothing was changed.
          </span>
          <span className="sh-alert__actions">
            <Button variant="secondary" onClick={() => void disk.refetch()}>
              Try again
            </Button>
          </span>
        </div>
      ) : null}
      {view ? (
        <>
          {view.drives.length ? (
            <ul className="sh-disk__drives" aria-label="Drives">
              {view.drives.map((drive) => (
                <DriveCard key={drive.drive} drive={drive} />
              ))}
            </ul>
          ) : (
            <p>No installed games to measure yet.</p>
          )}
          {view.games.length ? (
            <>
              <h3 className="sh-statp__label">Biggest games</h3>
              <ul className="sh-disk__list" aria-label="Biggest games">
                {games.map((game) => (
                  <Row key={game.gameId} game={game} now={now} />
                ))}
              </ul>
              {view.games.length > SHOWN ? (
                <Button
                  variant="ghost"
                  onClick={() => setAll((value) => !value)}
                >
                  {all ? 'Show fewer' : `Show all ${view.games.length}`}
                </Button>
              ) : null}
            </>
          ) : null}
          {view.unknown > 0 ? (
            <p className="sh-disk__note">
              {view.unknown} installed{' '}
              {view.unknown === 1 ? 'game’s size' : 'games’ sizes'} couldn’t be
              read, so {view.unknown === 1 ? 'it isn’t' : 'they aren’t'} listed.
              Nothing is estimated.
            </p>
          ) : null}
          <div className="sh-disk__own">
            <b>SHADOW HUB’s own files</b>
            <span>
              {view.ownBytes === null
                ? 'Not measured'
                : bytesText(view.ownBytes)}{' '}
              · your library, save backups and logs
            </span>
          </div>
          <PictureCache />
          <p className="sh-disk__note">
            Uninstalling opens the game’s own store to do it. SHADOW HUB never
            deletes a game itself.
          </p>
          <Button
            variant="ghost"
            onClick={() => void statsIpc.disk(true).then(() => disk.refetch())}
          >
            Measure again
          </Button>
        </>
      ) : null}
    </section>
  )
}
