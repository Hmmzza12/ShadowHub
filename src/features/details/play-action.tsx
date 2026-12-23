import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { Button, UnavailableButton } from '@/components/feedback/button'
import { ConfirmDialog } from '@/components/feedback/confirm-dialog'
import {
  availability,
  launchStateFor,
  minutesSince,
  storeLabel,
} from '@/components/library/game-text'
import {
  LAUNCH_STATUSES_QUERY_KEY,
  useLaunchStatuses,
  useNow,
} from '@/features/library/library-data'
import { playLaunch, runningLabelIn } from '@/features/motion/pack-1'
import { splashThen } from '@/features/motion/play-splash'
import { useRunningGame } from '@/features/shell/shell-data'
import { useLaunchControls } from './launch-controls'
import { MissingGame } from './missing-game'
import { DRIVE_AWAY } from './missing-words'
import { playIpc, type LibraryItem } from '@/lib/ipc'
import { cn } from '@/lib/utils'
import './details.css'

const PlayIcon = () => (
  <svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24">
    <path d="M7 5l12 7-12 7z" fill="currentColor" />
  </svg>
)

/**
 * The primary action for a game, shared by the detail pane and the details hero: Play with its
 * launching states (Batch C), or, for a game that isn't installed, the hand-off to its store.
 */
export function PlayAction({
  game,
  size = 'pane',
}: {
  game: LibraryItem
  size?: 'pane' | 'hero'
}) {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const launches = useLaunchStatuses()
  const runningGame = useRunningGame()
  const launch = launchStateFor(game.id, launches.data)
  const now = useNow(launch?.kind === 'running')
  const [dismissed, setDismissed] = useState<string | null>(null)
  const [confirmAlongside, setConfirmAlongside] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const state = availability(game)
  const store = storeLabel(game)
  const controls = useLaunchControls(game, launch, store)
  const row = useRef<HTMLDivElement>(null)
  const fill = useRef<HTMLSpanElement>(null)
  const runningLabel = useRef<HTMLElement>(null)
  // D66 (4): the label becomes "Running" with a small rise once the game has really started.
  const running = launch?.kind === 'running'
  const wasRunning = useRef(running)
  useEffect(() => {
    if (running && !wasRunning.current && runningLabel.current)
      runningLabelIn(runningLabel.current)
    wasRunning.current = running
  }, [running])
  const openDetails = () =>
    void navigate({ to: '/game/$gameId', params: { gameId: game.id } })

  const play = useMutation({
    mutationFn: async () => {
      const choices = await playIpc.choices(game.id)
      const usable = choices.filter((choice) => choice.available)
      if (usable.length === 1) {
        await splashThen(game.title, () =>
          playIpc.launch(game.id, usable[0]!.associationId),
        )
        return null
      }
      if (usable.length > 1)
        return 'This game has more than one way to start. Choose one in Properties.'
      // Pressing Play looked for the game again: one that is gone now shows Install or Not found.
      void queryClient.invalidateQueries({ queryKey: ['library'] })
      return (
        choices.find((choice) => choice.message)?.message ??
        'No way to start this game was found. Check its stores in Properties.'
      )
    },
    onSuccess: setNotice,
    onError: () => setNotice('The game couldn’t be started. Try again.'),
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: LAUNCH_STATUSES_QUERY_KEY }),
  })

  const start = () => {
    setDismissed(launch?.statusId ?? null)
    setNotice(null)
    // D66 (4): the button dips, a fill runs across it and the art pushes up a little.
    if (row.current)
      void playLaunch({
        button: row.current,
        fill: fill.current,
        cover:
          row.current
            .closest<HTMLElement>('.sh-hero, .sh-summary, .sh-pane')
            ?.querySelector<HTMLElement>('[data-play-art]') ?? null,
        running: () => {},
      })
    // Another game is running: its Play asks first (Batch C game running).
    if (runningGame && runningGame.gameId !== game.id) setConfirmAlongside(true)
    else play.mutate()
  }

  const failure =
    launch?.kind === 'failed' && launch.statusId !== dismissed ? launch : null
  const minutes =
    launch?.kind === 'running' ? minutesSince(launch.startedAt, now) : null

  return (
    <div className={cn('sh-play-action', `sh-play-action--${size}`)}>
      <div className="sh-play-action__row" ref={row}>
        <span className="sh-play-action__fill" ref={fill} aria-hidden="true" />
        {launch?.kind === 'running' ? (
          <UnavailableButton
            className="sh-play-action__running"
            reason={
              controls.message ?? 'Saves back up when you close the game.'
            }
          >
            <span className="sh-play-action__dot" aria-hidden="true" />
            <span ref={runningLabel}>
              Running{minutes === null ? '' : ` · ${minutes} min`}
            </span>
          </UnavailableButton>
        ) : state === 'ready' || launch?.kind === 'starting' ? (
          <Button
            variant="primary"
            className="sh-play-action__play"
            busy={launch?.kind === 'starting' || play.isPending}
            busyLabel={controls.closing ? 'Closing…' : 'Starting…'}
            onClick={start}
          >
            <PlayIcon />
            Play
          </Button>
        ) : state === 'away' ? (
          <UnavailableButton
            className="sh-play-action__running"
            reason={DRIVE_AWAY}
          >
            Drive not connected
          </UnavailableButton>
        ) : state === 'missing' ? (
          <MissingGame game={game} />
        ) : (
          <InstallAction game={game} />
        )}
        {controls.closing && running ? (
          <Button className="sh-play-action__close" busy busyLabel="Closing…">
            Close game
          </Button>
        ) : (
          controls.controls.map((control) => (
            <Button
              key={control.id}
              className="sh-play-action__close"
              variant={control.id === 'force' ? 'danger' : 'secondary'}
              busy={controls.pending}
              onClick={control.run}
            >
              {control.label}
            </Button>
          ))
        )}
      </div>
      {launch?.kind === 'starting' ? (
        <p className="sh-why" role="status">
          {controls.message}
        </p>
      ) : null}
      {notice && launch?.kind !== 'running' && launch?.kind !== 'starting' ? (
        <p className="sh-why" role="status">
          {notice}{' '}
          {size === 'pane' ? (
            <button type="button" className="sh-link" onClick={openDetails}>
              Open details
            </button>
          ) : null}
        </p>
      ) : null}
      {failure ? (
        <div className="sh-problem-row sh-problem-row--stacked" role="alert">
          <span className="sh-problem-row__text">
            <span className="sh-problem-row__dot" aria-hidden="true" />
            <span>
              <b>Couldn’t start {game.title}.</b> {failure.message}
            </span>
          </span>
          <span className="sh-problem-row__actions">
            <Button
              variant="ghost"
              onClick={() => setDismissed(failure.statusId)}
            >
              Dismiss
            </Button>
            <Button variant="secondary" onClick={start}>
              Try again
            </Button>
          </span>
        </div>
      ) : null}
      <ConfirmDialog
        open={confirmAlongside}
        title={`${runningGame?.title ?? 'Another game'} is still running`}
        description={`Start ${game.title} as well? Both games keep running, and each one's saves back up when it closes.`}
        confirmLabel={`Start ${game.title}`}
        onConfirm={() => {
          setConfirmAlongside(false)
          play.mutate()
        }}
        onCancel={() => setConfirmAlongside(false)}
      />
    </div>
  )
}

/** "Install" replaces Play: it opens the store's own install page (Batch C, D10). */
function InstallAction({ game }: { game: LibraryItem }) {
  const choices = useQuery({
    queryKey: ['handoff', 'install', game.id],
    queryFn: () => playIpc.handoffChoices(game.id, 'install'),
    retry: false,
  })
  const [error, setError] = useState<string | null>(null)
  const handoff = useMutation({
    mutationFn: (associationId: string) =>
      playIpc.handoff(game.id, associationId, 'install'),
    onSuccess: () => setError(null),
    onError: (cause) =>
      setError(
        typeof cause === 'string' ? cause : 'The store could not be opened.',
      ),
  })
  const usable = (choices.data ?? []).find((choice) => choice.available)
  const store = storeLabel(game) ?? 'its store'
  if (choices.isPending)
    return (
      <Button
        variant="primary"
        className="sh-play-action__play"
        busy
        busyLabel="Checking…"
      >
        Install
      </Button>
    )
  if (!usable)
    return (
      <UnavailableButton
        className="sh-play-action__running"
        reason={
          choices.data?.[0]?.message ||
          `Install it in ${store}; it shows here once it’s installed.`
        }
      >
        Install on {store}
      </UnavailableButton>
    )
  return (
    <span className="sh-play-action__install">
      <Button
        variant="primary"
        className="sh-play-action__play"
        busy={handoff.isPending}
        busyLabel="Opening…"
        aria-describedby={`install-why-${game.id}`}
        onClick={() => handoff.mutate(usable.associationId)}
      >
        Install on {usable.label} <span aria-hidden="true">↗</span>
      </Button>
      <span id={`install-why-${game.id}`} className="sh-why">
        {error ??
          `Opens ${usable.label} to install. SHADOW HUB never installs games itself.`}
      </span>
    </span>
  )
}
