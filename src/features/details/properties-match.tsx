import { useState, type ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Button } from '@/components/feedback/button'
import { unlinked } from '@/components/library/game-text'
import { CachedArtwork } from '@/features/library/cached-artwork'
import { artMatchIpc, type StoreCandidate } from '@/lib/art-match-ipc'
import type { LibraryItem } from '@/lib/ipc'

/** How alike a result's title is to the game's, in a word. */
function closeness(score: number) {
  if (score >= 0.9) return 'Same title'
  if (score >= 0.6) return 'Close'
  return 'Possible'
}

function Game({
  candidate,
  action,
}: {
  candidate: StoreCandidate
  action: ReactNode
}) {
  return (
    <li className="sh-props__result">
      <span className="sh-props__result-art" aria-hidden="true">
        {candidate.image ? (
          <CachedArtwork
            preview={candidate.image}
            alt=""
            className="sh-props__result-image"
            fallback={null}
          />
        ) : null}
      </span>
      <span className="sh-props__result-text">
        <b>{candidate.title}</b>
        <span>{closeness(candidate.score)}</span>
      </span>
      {action}
    </li>
  )
}

/**
 * D96: which Steam game a game added by hand or found in a folder is matched to, for its pictures. The
 * candidates the title look-up kept (D95) are listed to choose from, and the store can be searched by name.
 * Choosing a game uses its pictures (never over the person's own) and is remembered. A store game's pictures
 * are its store's own, so there is nothing to match.
 */
export function StoreMatchTab({ game }: { game: LibraryItem }) {
  const client = useQueryClient()
  const unmanaged = unlinked(game)
  const match = useQuery({
    queryKey: ['art-match', game.id],
    queryFn: () => artMatchIpc.candidates(game.id),
    enabled: unmanaged,
    retry: false,
  })
  const [typed, setTyped] = useState('')
  const [asked, setAsked] = useState<string | null>(null)
  const found = useQuery({
    queryKey: ['art-match', 'search', asked],
    queryFn: () => artMatchIpc.search(asked!),
    enabled: asked !== null,
    retry: false,
  })
  const link = useMutation({
    mutationFn: (candidate: StoreCandidate) =>
      artMatchIpc.link(
        game.id,
        candidate.appId,
        candidate.title,
        candidate.image,
      ),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['art-match', game.id] })
      void client.invalidateQueries({ queryKey: ['metadata'] })
      void client.invalidateQueries({ queryKey: ['library'] })
    },
  })
  if (!unmanaged)
    return (
      <p className="sh-props__note">
        This game comes from{' '}
        {game.sources.map((s) => s.sourceLabel).join(' and ')}, so its pictures
        and details are the store’s own. Matching by name is for games you added
        by hand or that were found in a folder.
      </p>
    )
  const linked = match.data?.linked ?? null
  const kept = match.data?.candidates ?? []
  const results = asked !== null ? (found.data ?? []) : kept
  const choose = (candidate: StoreCandidate) => (
    <Button
      variant="secondary"
      disabled={link.isPending || candidate.appId === linked?.appId}
      aria-label={`Use ${candidate.title}`}
      onClick={() => link.mutate(candidate)}
    >
      {candidate.appId === linked?.appId ? 'In use' : 'Use this game'}
    </Button>
  )
  return (
    <>
      {linked ? (
        <ul className="sh-props__results" aria-label="Matched game">
          <Game
            candidate={linked}
            action={
              <span className="sh-props__note">
                Steam store page · used for pictures
              </span>
            }
          />
        </ul>
      ) : (
        <p className="sh-props__note">
          {kept.length
            ? 'No game on Steam was sure enough to use. Choose the right one below, or search by name.'
            : 'No game on Steam is matched yet. Search the store by name.'}
        </p>
      )}
      <form
        className="sh-props__row"
        onSubmit={(event) => {
          event.preventDefault()
          setAsked(typed.trim() || null)
        }}
      >
        <input
          className="sh-props__input"
          aria-label="Search the Steam store by name"
          value={typed}
          placeholder={game.title}
          maxLength={200}
          onChange={(event) => setTyped(event.target.value)}
        />
        <Button type="submit" variant="secondary">
          Search
        </Button>
      </form>
      <p className="sh-props__note">
        Wrong game? Search the store by name and pick the right one. Nothing is
        bought or installed.
      </p>
      {asked !== null && found.isPending ? (
        <p role="status" className="sh-props__note">
          Searching…
        </p>
      ) : null}
      {found.isError ? (
        <p role="alert" className="sh-props__error">
          Steam’s store could not be searched. Try again in a moment.
        </p>
      ) : null}
      {results.length ? (
        <ul
          className="sh-props__results"
          aria-label={asked !== null ? 'Search results' : 'Close matches'}
        >
          {results.map((candidate) => (
            <Game
              key={candidate.appId}
              candidate={candidate}
              action={choose(candidate)}
            />
          ))}
        </ul>
      ) : asked !== null && found.isSuccess ? (
        <p className="sh-props__note">Nothing on Steam goes by that name.</p>
      ) : null}
      {link.isError ? (
        <p role="alert" className="sh-props__error">
          That game’s pictures could not be used. Try again in a moment.
        </p>
      ) : null}
    </>
  )
}
