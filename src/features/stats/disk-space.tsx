import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { Button } from '@/components/feedback/button'
import { ConfirmDialog } from '@/components/feedback/confirm-dialog'
import { CachedArtwork } from '@/features/library/cached-artwork'
import {
  SettingRow,
  SettingsSection,
} from '@/features/settings/settings-controls'
import { ago } from '@/features/shell/shell-data'
import { diagnosticIpc, playIpc } from '@/lib/ipc'
import { saveIpc } from '@/lib/save-ipc'
import {
  bytesText,
  statsIpc,
  type DiskDrive,
  type DiskGame,
} from '@/lib/stats-ipc'
import './stats.css'

const SHOWN = 12

function DriveRow({ drive }: { drive: DiskDrive }) {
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
        <b>
          {drive.drive}
          {drive.label ? ` · ${drive.label}` : ''}
        </b>
        <span>
          {total !== null && free !== null
            ? `${bytesText(free)} free of ${bytesText(total)}`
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
          <i className="sh-disk__games" aria-hidden="true" />
          Games {bytesText(drive.gamesBytes)}
        </span>
        {other !== null ? (
          <span>
            <i className="sh-disk__other" aria-hidden="true" />
            Everything else {bytesText(other)}
          </span>
        ) : null}
      </p>
    </li>
  )
}

function GameRow({ game, now }: { game: DiskGame; now: number }) {
  const [notice, setNotice] = useState<string | null>(null)
  const choices = useQuery({
    queryKey: ['handoff', 'uninstall', game.gameId],
    queryFn: () => playIpc.handoffChoices(game.gameId, 'uninstall'),
    retry: false,
  })
  const via = choices.data?.find((choice) => choice.available)
  // A game no store can uninstall: its own folder, when it has one that can be shown.
  const folder = useQuery({
    queryKey: ['game', 'folder', game.gameId],
    queryFn: () => playIpc.folder(game.gameId),
    enabled: choices.isError || (choices.isSuccess && !via),
    retry: false,
  })
  const run = (work: Promise<void>, failed: string) =>
    void work
      .then(() => setNotice(null))
      .catch((cause: unknown) =>
        setNotice(typeof cause === 'string' ? cause : failed),
      )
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
            onClick={() =>
              run(
                playIpc.handoff(game.gameId, via.associationId, 'uninstall'),
                'The store could not be opened.',
              )
            }
          >
            Uninstall in {via.label} ↗
          </Button>
        ) : folder.data ? (
          <Button
            onClick={() =>
              run(
                playIpc.openFolder(game.gameId),
                'The folder could not be opened.',
              )
            }
          >
            Open folder
          </Button>
        ) : choices.isPending || folder.isLoading ? null : (
          <span className="sh-disk__none">Uninstall from its own store</span>
        )}
        {notice ? <span role="status">{notice}</span> : null}
      </span>
    </li>
  )
}

/** The picture cache: its size, and Clear (asks first; the pictures come back by themselves). */
function Pictures() {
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
    <>
      <SettingRow
        title="Artwork and icons"
        description={
          view ? (
            <>
              {bytesText(view.bytes)} · {view.pictures.toLocaleString()}{' '}
              downloaded {view.pictures === 1 ? 'picture' : 'pictures'}, safe to
              clear. They come back when needed.
              {view.keptPictures > 0
                ? ` ${view.keptPictures.toLocaleString()} of them ${view.keptPictures === 1 ? 'is' : 'are'} your own (${bytesText(view.keptBytes)}) and stay when you clear.`
                : ''}
            </>
          ) : usage.isError ? (
            'Not measured'
          ) : (
            'Measuring…'
          )
        }
        extra={
          result ? (
            <p className="sh-set-note" role="status">
              {result}
            </p>
          ) : undefined
        }
      >
        <Button
          aria-label="Clear artwork and icons"
          disabled={!view}
          onClick={() => setAsking(true)}
        >
          Clear
        </Button>
      </SettingRow>
      <ConfirmDialog
        open={asking}
        title="Clear artwork and icons?"
        description="Covers, backgrounds and achievement icons are removed from this PC and downloaded again by themselves. Your own images stay. Nothing is lost."
        confirmLabel="Clear pictures"
        busy={busy}
        busyLabel="Clearing…"
        onConfirm={clear}
        onCancel={() => setAsking(false)}
      />
    </>
  )
}

/** Settings › Disk space: the drives with games on them, SHADOW HUB's own files, the biggest games. */
export function DiskSpace() {
  const navigate = useNavigate()
  const [all, setAll] = useState(false)
  const disk = useQuery({
    queryKey: ['stats', 'disk'],
    queryFn: () => statsIpc.disk(false),
    retry: false,
    staleTime: 60_000,
  })
  const saves = useQuery({
    queryKey: ['saves', null],
    queryFn: () => saveIpc.view(null),
    retry: false,
  })
  const again = useMutation({
    mutationFn: () => statsIpc.disk(true).then(() => disk.refetch()),
  })
  const logs = useMutation({ mutationFn: diagnosticIpc.openFolder })
  const view = disk.data
  const [now] = useState(() => Date.now())
  const games = view ? (all ? view.games : view.games.slice(0, SHOWN)) : []
  const backups = saves.data?.storedBytes
  return (
    <section aria-label="Disk space">
      {disk.isPending ? (
        <p className="sh-set-note" role="status" aria-busy="true">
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
        <SettingsSection title="Drives">
          {view.drives.length ? (
            <ul className="sh-disk__drives" aria-label="Drives">
              {view.drives.map((drive) => (
                <DriveRow key={drive.drive} drive={drive} />
              ))}
            </ul>
          ) : (
            <SettingRow title="No installed games to measure yet." />
          )}
        </SettingsSection>
      ) : null}
      <SettingsSection title="SHADOW HUB’s own files">
        <Pictures />
        <SettingRow
          title="Save backups"
          description={
            saves.isPending
              ? 'Measuring…'
              : `${backups == null ? 'Not measured' : bytesText(backups)} · your local copies, managed in Saves & backups.`
          }
        >
          <Button
            onClick={() =>
              void navigate({ to: '/settings', search: { page: 'saves' } })
            }
          >
            Open Saves &amp; backups
          </Button>
        </SettingRow>
        <SettingRow
          title="Logs"
          description={`${view ? (view.logsBytes == null ? 'Not measured' : bytesText(view.logsBytes)) : 'Measuring…'} · only the newest 4 MB are kept.`}
          extra={
            logs.error ? (
              <p className="sh-set-error" role="alert">
                {typeof (logs.error as unknown) === 'string'
                  ? String(logs.error)
                  : 'The logs folder could not be opened.'}
              </p>
            ) : undefined
          }
        >
          <Button variant="ghost" onClick={() => logs.mutate()}>
            Open folder
          </Button>
        </SettingRow>
      </SettingsSection>
      {view?.ownBytes != null ? (
        <p className="sh-set-note">
          {bytesText(view.ownBytes)} in all, with your library and the app’s own
          cache.
        </p>
      ) : null}
      {view?.games.length ? (
        <SettingsSection title="Biggest games">
          <ul className="sh-disk__list" aria-label="Biggest games">
            {games.map((game) => (
              <GameRow key={game.gameId} game={game} now={now} />
            ))}
          </ul>
        </SettingsSection>
      ) : null}
      {view ? (
        <>
          {view.games.length ? (
            <p className="sh-set-note">
              SHADOW HUB never deletes games itself: each one opens the store or
              folder it came from.
            </p>
          ) : null}
          {view.unknown > 0 ? (
            <p className="sh-set-note">
              {view.unknown} installed{' '}
              {view.unknown === 1 ? 'game’s size' : 'games’ sizes'} couldn’t be
              read, so {view.unknown === 1 ? 'it isn’t' : 'they aren’t'} listed.
              Nothing is estimated.
            </p>
          ) : null}
          <div className="sh-set-actions">
            {view.games.length > SHOWN ? (
              <Button onClick={() => setAll((value) => !value)}>
                {all ? 'Show fewer' : `Show all ${view.games.length}`}
              </Button>
            ) : null}
            <Button
              variant="ghost"
              busy={again.isPending}
              busyLabel="Measuring…"
              onClick={() => again.mutate()}
            >
              Measure again
            </Button>
          </div>
        </>
      ) : null}
    </section>
  )
}
