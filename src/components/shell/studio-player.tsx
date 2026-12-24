import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { GameArt } from '@/components/library/game-art'
import { formatPlaytime } from '@/components/library/game-text'
import { PlayAction } from '@/features/details/play-action'
import { gameFacts } from '@/features/details/details-data'
import { useUiPreferences } from '@/features/settings/ui-preferences'
import { ago, useRunningGame } from '@/features/shell/shell-data'
import { useSaveFolderGone } from '@/features/saves/missing-folders'
import { libraryIpc } from '@/lib/ipc'
import { metadataIpc } from '@/lib/metadata-ipc'
import { saveIpc } from '@/lib/save-ipc'
import './studio-player.css'

/**
 * Studio's player bar (ST1): the game you played last (or are playing), Play, how far through the
 * story you are, and when its saves were last backed up. Only real data: the story bar needs a
 * known time to beat, the saves line needs a profile with a copy; without them the line is left out.
 */
export function StudioPlayerBar() {
  const navigate = useNavigate()
  const ui = useUiPreferences()
  const running = useRunningGame()
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!running) return
    const timer = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(timer)
  }, [running])
  const last = useQuery({
    queryKey: ['library', 'continue'],
    queryFn: () =>
      libraryIpc.page(0, 1, 'recent', '', {
        sort: 'recent',
        installedOnly: false,
      }),
    retry: false,
  })
  const game = last.data?.items[0]
  const details = useQuery({
    queryKey: ['metadata', 'details', game?.id],
    queryFn: () => metadataIpc.details(game!.id),
    enabled: !!game?.lastPlayedAt,
    retry: false,
    staleTime: 60_000,
  })
  const saves = useQuery({
    queryKey: ['saves', game?.id ?? null],
    queryFn: () => saveIpc.view(game!.id),
    enabled: !!game?.lastPlayedAt,
    retry: false,
  })
  const gone = useSaveFolderGone(game?.id ?? '')
  if (!ui.preferences.playerBar || !game?.lastPlayedAt) return null

  const main = gameFacts(details.data).completion?.mainMinutes
  const played = game.playedMs ?? 0
  const story = main ? Math.min(1, played / (main * 60_000)) : null
  const left = main ? Math.max(0, main * 60_000 - played) : 0
  const copies = (saves.data?.profiles ?? [])
    .flatMap((profile) => profile.history)
    .filter((copy) => copy.state !== 'pruned')
  const newest = copies.reduce((at, copy) => Math.max(at, copy.createdAt), 0)
  const minutes =
    running && running.startedAt
      ? Math.max(0, Math.floor((now - running.startedAt) / 60_000))
      : null
  const playing = running?.gameId === game.id

  return (
    <footer className="sh-player" aria-label="Player">
      <button
        type="button"
        className="sh-player__game"
        onClick={() =>
          void navigate({ to: '/game/$gameId', params: { gameId: game.id } })
        }
      >
        <GameArt
          className="sh-player__art"
          coverId={game.coverId}
          heroId={game.heroId}
          logoId={game.logoId}
          title={game.title}
        />
        <span className="sh-player__text">
          <span className="sh-player__title">{game.title}</span>
          <span className="sh-player__sub">
            {playing
              ? `Playing${minutes === null ? '' : ` · ${minutes} min`}`
              : `Last played ${ago(game.lastPlayedAt, now)}${
                  played ? ` · ${formatPlaytime(played)}` : ''
                }`}
          </span>
        </span>
      </button>
      <div className="sh-player__play">
        <PlayAction game={game} />
      </div>
      <div className="sh-player__story">
        {story === null ? (
          <span className="sh-player__time">
            {played ? `${formatPlaytime(played)} played` : 'Not played yet'}
          </span>
        ) : (
          <>
            <div
              className="sh-player__bar"
              role="progressbar"
              aria-label="Story"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(story * 100)}
            >
              <i style={{ width: `${story * 100}%` }} />
            </div>
            <div className="sh-player__row">
              <span className="sh-player__time">
                Story {Math.round(story * 100)}%
              </span>
              <span className="sh-player__time">
                {left > 0 ? `~${formatPlaytime(left)} left` : 'Story done'}
              </span>
            </div>
          </>
        )}
      </div>
      <div className="sh-player__saves">
        {gone ? (
          <>
            <span className="sh-dot sh-dot--problems" aria-hidden="true" />
            Save folder missing
          </>
        ) : newest > 0 ? (
          <>
            <span className="sh-dot sh-dot--saves" aria-hidden="true" />
            Saves backed up · {ago(newest, now)}
          </>
        ) : null}
      </div>
    </footer>
  )
}
