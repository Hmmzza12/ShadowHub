import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useParams } from '@tanstack/react-router'
import { libraryIpc, playIpc } from '@/lib/ipc'
import { metadataIpc, metadataError } from '@/lib/metadata-ipc'
import { achievementIpc } from '@/lib/achievement-ipc'
import { CachedArtwork } from '@/features/library/cached-artwork'

export function CouchDetails() {
  const { gameId } = useParams({ from: '/couch/game/$gameId' })
  const client = useQueryClient()
  const [source, setSource] = useState<string | null>(null)
  const [error, setError] = useState('')
  const dispatching = useRef(false)
  const details = useQuery({
    queryKey: ['metadata', gameId],
    queryFn: () => metadataIpc.details(gameId),
  })
  const choices = useQuery({
    queryKey: ['play', 'choices', gameId],
    queryFn: () => playIpc.choices(gameId),
  })
  const statuses = useQuery({
    queryKey: ['play', 'statuses'],
    queryFn: playIpc.statuses,
    refetchInterval: 2000,
  })
  const time = useQuery({
    queryKey: ['playtime', gameId],
    queryFn: () => playIpc.time(gameId),
    refetchInterval: 2000,
  })
  const achievements = useQuery({
    queryKey: ['achievements', gameId],
    queryFn: () => achievementIpc.details(gameId),
  })
  const choice = source
    ? choices.data?.find((c) => c.associationId === source)
    : (choices.data?.find((c) => c.preferred) ??
      (choices.data?.length === 1 ? choices.data[0] : undefined))
  const status = statuses.data?.find((s) => s.gameId === gameId)
  const focusedGame = useRef('')
  useEffect(() => {
    if (
      !details.data ||
      choices.isPending ||
      statuses.isPending ||
      focusedGame.current === gameId
    )
      return
    focusedGame.current = gameId
    const frame = requestAnimationFrame(() =>
      document
        .querySelector<HTMLElement>('.couch-details button:not(:disabled)')
        ?.focus(),
    )
    return () => cancelAnimationFrame(frame)
  }, [details.data, choices.isPending, statuses.isPending, gameId])
  const busy =
    !!status &&
    ['preparing', 'launching', 'waiting', 'running'].includes(status.state)
  const launch = useMutation({
    mutationFn: async () => {
      if (dispatching.current || busy || !choice?.available) return
      dispatching.current = true
      try {
        const result = await playIpc.launch(gameId, choice.associationId)
        client.setQueryData(
          ['play', 'statuses'],
          (old: Awaited<ReturnType<typeof playIpc.statuses>> | undefined) => [
            result,
            ...(old ?? []).filter((s) => s.id !== result.id),
          ],
        )
      } finally {
        dispatching.current = false
      }
    },
    onError: (cause) => setError(metadataError(cause)),
  })
  const edit = useMutation({
    mutationFn: async (action: 'favorite' | 'prefer') => {
      if (!details.data) return
      if (action === 'prefer' && choice)
        await libraryIpc.prefer(
          gameId,
          choice.associationId,
          details.data.revision,
        )
      else if (action === 'favorite')
        await metadataIpc.collection(
          {
            gameId,
            favorite: !details.data.collection?.favorite,
            status: details.data.collection?.status ?? null,
            hidden: details.data.collection?.hidden ?? false,
            updatedAt: details.data.collection?.updatedAt ?? 0,
          },
          details.data.revision,
        )
    },
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: ['metadata', gameId] }),
        client.invalidateQueries({ queryKey: ['play', 'choices', gameId] }),
        client.invalidateQueries({ queryKey: ['library'] }),
      ])
    },
    onError: (cause) => setError(metadataError(cause)),
  })
  if (details.isPending)
    return <p role="status">Loading cached game details…</p>
  if (!details.data)
    return (
      <section>
        <h1>Game details unavailable</h1>
        <button data-focus-default onClick={() => void details.refetch()}>
          Retry
        </button>
        <Link to="/couch">Library</Link>
      </section>
    )
  const data = details.data
  const cover = data.artwork.find((a) => a.kind === 'cover' && a.selected)
  return (
    <section className="couch-details">
      <div className="couch-detail-cover">
        <CachedArtwork id={cover?.id} alt="" />
      </div>
      <div>
        <Link to="/couch">Back to library</Link>
        <h1>{data.title}</h1>
        <p>
          {data.collection?.status === 'wanted'
            ? 'Wishlist'
            : (data.collection?.status ?? 'Your collection')}
        </p>
        {error && (
          <p role="alert">
            {error} <button onClick={() => setError('')}>Dismiss</button>
          </p>
        )}
        <div className="couch-actions">
          <button
            data-focus-default
            disabled={
              !choice?.available ||
              busy ||
              launch.isPending ||
              statuses.isPending ||
              statuses.isError
            }
            onClick={() => {
              setError('')
              launch.mutate()
            }}
          >
            Play
          </button>
          <button
            data-action="favorite"
            aria-pressed={!!data.collection?.favorite}
            disabled={edit.isPending}
            onClick={() => edit.mutate('favorite')}
          >
            {data.collection?.favorite ? 'Remove favorite' : 'Favorite'}
          </button>
        </div>
        {status && (
          <p role="status">
            {status.state === 'running'
              ? 'Running · game process confirmed'
              : `${status.state} · ${status.message}`}
          </p>
        )}
        {status && ['preparing', 'waiting'].includes(status.state) && (
          <button
            onClick={() =>
              void playIpc
                .cancel(status.id)
                .then(() => statuses.refetch())
                .catch((cause) => setError(metadataError(cause)))
            }
          >
            Cancel waiting
          </button>
        )}
        {statuses.isError && (
          <p role="alert">
            Launch status unavailable.{' '}
            <button onClick={() => void statuses.refetch()}>
              Retry status
            </button>
          </p>
        )}
        <h2>Launch source</h2>
        {choices.isPending ? (
          <p>Checking installed sources…</p>
        ) : choices.isError ? (
          <p role="alert">
            Source checks failed.{' '}
            <button onClick={() => void choices.refetch()}>
              Retry sources
            </button>
          </p>
        ) : !choices.data?.length ? (
          <p>
            No launch source. Configure installation or emulator profile in
            desktop Settings.
          </p>
        ) : (
          <div className="couch-source-list">
            {choices.data.map((c) => (
              <button
                key={c.associationId}
                aria-pressed={choice?.associationId === c.associationId}
                onClick={() => setSource(c.associationId)}
              >
                <strong>
                  {c.label}
                  {c.preferred ? ' · Preferred' : ''}
                </strong>
                <span>
                  {c.available ? 'Ready' : 'Unavailable'} · {c.message}
                </span>
              </button>
            ))}
          </div>
        )}
        {!choice && !!choices.data?.length && (
          <p>Select a source before playing.</p>
        )}
        {choice && (
          <button
            disabled={edit.isPending || !choice.available || choice.preferred}
            onClick={() => edit.mutate('prefer')}
          >
            Use selected source by default
          </button>
        )}
        <h2>Playtime</h2>
        <p>
          Local:{' '}
          {time.data
            ? `${Math.round(time.data.localMs / 60000)} minutes`
            : time.isError
              ? 'Unavailable'
              : 'Loading…'}
        </p>
        {time.data?.reported.map((r) => (
          <p key={r.gameSourceId}>
            Platform-reported: {Math.round(r.reportedMs / 60000)} minutes
            (separate from local)
          </p>
        ))}
        <h2>Achievements</h2>
        {achievements.data ? (
          <>
            <p>
              {achievements.data.providerName ?? 'No provider'} ·{' '}
              {achievements.data.unlocked} / {achievements.data.total}
            </p>
            <p>{achievements.data.message}</p>
            <details>
              <summary>View cached achievements</summary>
              <ul>
                {achievements.data.items.map((a) => (
                  <li key={a.id}>
                    {a.name} · {a.state}
                  </li>
                ))}
              </ul>
            </details>
          </>
        ) : (
          <p>
            {achievements.isError
              ? 'Achievement summary unavailable; library and launch remain usable.'
              : 'Loading cached achievements…'}
          </p>
        )}
        <p className="couch-muted">
          For metadata editing, session corrections, provider configuration and
          ROM profiles, use desktop mode.
        </p>
      </div>
    </section>
  )
}
