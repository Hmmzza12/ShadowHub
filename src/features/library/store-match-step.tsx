import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toasts } from '@/features/feedback/toast-queue'
import { useTvWindow } from '@/features/details/properties-context'
import { Btn, Field } from '@/features/details/properties-kit'
import { artMatchIpc, type StoreCandidate } from '@/lib/art-match-ipc'
import { manualIpc } from '@/lib/manual-ipc'
import { metadataIpc } from '@/lib/metadata-ipc'
import { CachedArtwork } from './cached-artwork'
import { usePictureCounts } from './picture-counts'
import './store-match-step.css'

/** How alike a result's title is to the game's, in a word. */
export function closeness(score: number) {
  if (score >= 0.9) return 'Same title'
  if (score >= 0.6) return 'Close'
  return 'Possible'
}

/** A candidate's picture, through the app's own picture cache (never straight from the web). */
export function MatchPicture({ candidate }: { candidate: StoreCandidate }) {
  return (
    <span className="sh-sm__art" aria-hidden="true">
      {candidate.image ? (
        <CachedArtwork
          preview={candidate.image}
          alt=""
          className="sh-sm__image"
          skeleton
          fallback={null}
        />
      ) : null}
    </span>
  )
}

/**
 * The store match step (design 09): the Steam games a name may be, with their covers, the best one marked, to choose
 * from with one click; "Search another name"; "Use my own picture"; and, where asked for, "Skip match". Used after a game
 * is added (the Add a game window) and by Properties › Store match. Choosing a game uses its pictures (never over the
 * person's own) and is remembered.
 */
export function StoreMatchStep({
  gameId,
  title,
  linkedAppId,
  onSkip,
  onChosen,
}: {
  gameId: string
  title: string
  /** The match in use now, when the caller knows it. */
  linkedAppId?: string | null
  /** Shows "Skip match" and calls this when it is pressed. */
  onSkip?: () => void
  onChosen?: (candidate: StoreCandidate) => void
}) {
  const client = useQueryClient()
  const tv = useTvWindow()
  const [asked, setAsked] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const kept = useQuery({
    queryKey: ['art-match', gameId],
    queryFn: () => artMatchIpc.candidates(gameId),
    retry: false,
  })
  // A game just added has no kept candidates yet: the store is searched for its name.
  const fallback = useQuery({
    queryKey: ['art-match', 'search', title],
    queryFn: () => artMatchIpc.search(title),
    enabled: kept.isSuccess && kept.data.candidates.length === 0,
    retry: false,
  })
  const found = useQuery({
    queryKey: ['art-match', 'search', asked],
    queryFn: () => artMatchIpc.search(asked!),
    enabled: asked !== null,
    retry: false,
  })
  const linked = kept.data?.linked ?? null
  const list =
    asked !== null
      ? (found.data ?? [])
      : kept.data && kept.data.candidates.length > 0
        ? kept.data.candidates
        : (fallback.data ?? [])
  const results = [...list].sort((a, b) => b.score - a.score).slice(0, 4)
  const current = linkedAppId ?? linked?.appId ?? null
  const best = results[0] && results[0].score >= 0.6 ? results[0].appId : null
  usePictureCounts(
    'store-match',
    results.map((candidate) => candidate.image ?? null),
  )
  const link = useMutation({
    mutationFn: (candidate: StoreCandidate) =>
      artMatchIpc.link(
        gameId,
        candidate.appId,
        candidate.title,
        candidate.image,
      ),
    onSuccess: (_filled, candidate) => {
      void client.invalidateQueries({ queryKey: ['art-match', gameId] })
      void client.invalidateQueries({ queryKey: ['metadata'] })
      void client.invalidateQueries({ queryKey: ['library'] })
      onChosen?.(candidate)
    },
  })
  const ownPicture = async () => {
    setMessage(null)
    try {
      const path = await manualIpc.pickCover()
      if (!path) return
      await metadataIpc.setArtworkFromFile(gameId, 'cover', path)
      void client.invalidateQueries({ queryKey: ['metadata'] })
      void client.invalidateQueries({ queryKey: ['library'] })
      void client.invalidateQueries({ queryKey: ['artwork'] })
      toasts.done({ title: 'Picture set', detail: title })
    } catch (error) {
      setMessage(
        typeof error === 'string' ? error : 'That picture could not be used.',
      )
    }
  }
  const searching =
    (asked !== null && found.isPending) ||
    kept.isPending ||
    (fallback.isFetching && results.length === 0)
  return (
    <div className="sh-sm">
      {results.length > 0 ? (
        <div
          className="sh-sm__grid"
          role="group"
          aria-label={asked !== null ? 'Search results' : 'Close matches'}
        >
          {results.map((candidate) => (
            <button
              key={candidate.appId}
              type="button"
              className="sh-sm__opt"
              data-on={candidate.appId === current || undefined}
              disabled={link.isPending}
              aria-label={`Use ${candidate.title}`}
              onClick={() => link.mutate(candidate)}
            >
              <MatchPicture candidate={candidate} />
              <b>{candidate.title}</b>
              <span>
                {candidate.appId === current
                  ? 'In use'
                  : closeness(candidate.score)}
              </span>
              {candidate.appId === best ? (
                <span className="sh-sm__best">BEST MATCH</span>
              ) : null}
            </button>
          ))}
        </div>
      ) : searching ? (
        <p role="status" className="sh-sm__note">
          Searching…
        </p>
      ) : (
        <p className="sh-sm__note">
          {asked !== null
            ? 'Nothing on Steam goes by that name.'
            : 'No game on Steam looks like this one. Search another name, or use your own picture.'}
        </p>
      )}
      {found.isError || kept.isError ? (
        <p role="alert" className="sh-sm__error">
          Steam’s store could not be searched. Try again in a moment.
        </p>
      ) : null}
      {link.isError ? (
        <p role="alert" className="sh-sm__error">
          That game’s pictures could not be used. Try again in a moment.
        </p>
      ) : null}
      {message ? (
        <p role="alert" className="sh-sm__error">
          {message}
        </p>
      ) : null}
      <div className="sh-sm__search">
        <Field
          label="Search the Steam store by name"
          value={asked ?? ''}
          placeholder={title}
          maxLength={200}
          onCommit={(text) => setAsked(text || null)}
        />
        <Btn tone="primary" onClick={() => setAsked(asked ?? title)}>
          Search
        </Btn>
      </div>
      <div className="sh-sm__more">
        {tv ? null : (
          <Btn onClick={() => void ownPicture()}>Use my own picture</Btn>
        )}
        {onSkip ? <Btn onClick={onSkip}>Skip match</Btn> : null}
      </div>
    </div>
  )
}
