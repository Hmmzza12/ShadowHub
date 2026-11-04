import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Button, UnavailableButton } from '@/components/feedback/button'
import { ConfirmDialog } from '@/components/feedback/confirm-dialog'
import { SaveStatus } from '@/components/library/save-status'
import {
  isInstalled,
  launchStateFor,
  minutesSince,
  storeLabel,
} from '@/components/library/game-text'
import { useRunningGame } from '@/features/shell/shell-data'
import { playIpc, type LibraryItem } from '@/lib/ipc'
import {
  LAUNCH_STATUSES_QUERY_KEY,
  useLaunchStatuses,
  useNow,
} from './library-data'
import { librarySelection } from './selection'
import '@/components/library/library.css'

const PlayIcon = () => (
  <svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24">
    <path d="M7 5l12 7-12 7z" fill="currentColor" />
  </svg>
)

/**
 * The top of the detail pane for the selected game: title, store and install chips, and Play with
 * its launching states (Batch C). The rest of the pane (stats, saves card, about) comes in 5.5.
 */
export function GameSummary({ game }: { game: LibraryItem }) {
  const queryClient = useQueryClient()
  const launches = useLaunchStatuses()
  const runningGame = useRunningGame()
  const launch = launchStateFor(game.id, launches.data)
  const now = useNow(launch?.kind === 'running')
  const [dismissed, setDismissed] = useState<string | null>(null)
  const [confirmAlongside, setConfirmAlongside] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const installed = isInstalled(game)
  const store = storeLabel(game)

  const play = useMutation({
    mutationFn: async () => {
      const usable = (await playIpc.choices(game.id)).filter(
        (choice) => choice.available,
      )
      if (usable.length === 1) {
        await playIpc.launch(game.id, usable[0]!.associationId)
        return 'started' as const
      }
      return usable.length === 0 ? ('none' as const) : ('choose' as const)
    },
    onSuccess: (outcome) => {
      if (outcome === 'choose') librarySelection.openDetails(game)
      setNotice(
        outcome === 'none'
          ? 'No way to start this game was found. Open details to check its stores.'
          : null,
      )
    },
    onError: () =>
      setNotice('The game couldn’t be started. Open details to try again.'),
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: LAUNCH_STATUSES_QUERY_KEY }),
  })

  const start = () => {
    setDismissed(launch?.statusId ?? null)
    setNotice(null)
    // Another game is running: its Play asks first (Batch C game running).
    if (runningGame && runningGame.gameId !== game.id) setConfirmAlongside(true)
    else play.mutate()
  }

  const failure =
    launch?.kind === 'failed' && launch.statusId !== dismissed ? launch : null
  const minutes =
    launch?.kind === 'running' ? minutesSince(launch.startedAt, now) : null

  return (
    <div className="sh-summary">
      <h2 className="sh-summary__title">{game.title}</h2>
      <div className="sh-summary__chips">
        {store ? <span className="sh-chip">{store}</span> : null}
        <span className="sh-chip">
          {installed ? 'Installed' : 'Not installed'}
        </span>
      </div>

      <div className="sh-summary__actions">
        {launch?.kind === 'running' ? (
          <UnavailableButton
            className="sh-summary__running"
            reason="Saves back up when you close the game."
          >
            <span className="sh-summary__run-dot" aria-hidden="true" />
            Running{minutes === null ? '' : ` · ${minutes} min`}
          </UnavailableButton>
        ) : installed ? (
          <Button
            variant="primary"
            className="sh-btn--lg sh-summary__play"
            busy={launch?.kind === 'starting' || play.isPending}
            busyLabel="Starting…"
            onClick={start}
          >
            <PlayIcon />
            Play
          </Button>
        ) : (
          <p className="sh-why">
            Install it in {store ?? 'its store'}; it shows here once it’s
            installed. SHADOW HUB never installs games itself.
          </p>
        )}
      </div>
      {launch?.kind === 'starting' ? (
        <p className="sh-why" role="status">
          {store ?? 'The store'} is opening {game.title}
        </p>
      ) : null}
      {notice ? (
        <p className="sh-why" role="status">
          {notice}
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

      <div className="sh-summary__saves">
        <SaveStatus status={game.saveStatus ?? 'local'} />
      </div>
      <Button
        variant="ghost"
        onClick={() => librarySelection.openDetails(game)}
      >
        Open details
      </Button>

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
