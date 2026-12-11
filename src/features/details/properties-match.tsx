import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { unlinked } from '@/components/library/game-text'
import { CachedArtwork } from '@/features/library/cached-artwork'
import { usePictureCounts } from '@/features/library/picture-counts'
import { artMatchIpc, type StoreCandidate } from '@/lib/art-match-ipc'
import type { LibraryItem } from '@/lib/ipc'
import { Btn, Field, Pane, Row, Section, Toggle } from './properties-kit'

/** How alike a result's title is to the game's, in a word. */
function closeness(score: number) {
  if (score >= 0.9) return 'Same title'
  if (score >= 0.6) return 'Close'
  return 'Possible'
}

function Picture({ candidate }: { candidate: StoreCandidate }) {
  return (
    <span className="sh-pw__cand-art" aria-hidden="true">
      {candidate.image ? (
        <CachedArtwork
          preview={candidate.image}
          alt=""
          className="sh-pw__cand-image"
          fallback={null}
        />
      ) : null}
    </span>
  )
}

/**
 * D96: which Steam game a game added by hand or found in a folder is matched to, for its pictures. The
 * candidates the title look-up kept (D95) are shown to choose from, and the store can be searched by name.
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
  const skipped = useQuery({
    queryKey: ['art-match', 'skipped', game.id],
    queryFn: () => artMatchIpc.skipped(game.id),
    enabled: unmanaged,
    retry: false,
  })
  const skip = useMutation({
    mutationFn: (on: boolean) => artMatchIpc.setSkipped(game.id, on),
    onSettled: () =>
      client.invalidateQueries({ queryKey: ['art-match', 'skipped', game.id] }),
  })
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
  const kept = match.data?.candidates ?? []
  const results = (asked !== null ? (found.data ?? []) : kept).slice(0, 8)
  usePictureCounts(
    'store-match',
    results.map((candidate) => candidate.image ?? null),
  )
  const description =
    'Used for artwork, details, trailers and achievements. Nothing is bought or installed.'
  if (!unmanaged)
    return (
      <Pane title="Store match" description={description}>
        <Section>
          <Row
            title={game.sources.map((s) => s.sourceLabel).join(' and ')}
            hint="This game comes from its store, so its pictures and details are the store’s own. Matching by name is for games you added by hand or that were found in a folder."
          />
        </Section>
      </Pane>
    )
  const linked = match.data?.linked ?? null
  return (
    <Pane title="Store match" description={description}>
      <Section label="Matched game">
        {linked ? (
          <div className="sh-pw__row">
            <span className="sh-pw__match-art">
              <Picture candidate={linked} />
            </span>
            <div className="sh-pw__rt">
              <div className="sh-pw__t">{linked.title}</div>
              <div className="sh-pw__d">
                Steam store page · {closeness(linked.score).toLowerCase()}
              </div>
            </div>
            <div className="sh-pw__r">
              <Btn onClick={() => void artMatchIpc.openStorePage(linked.appId)}>
                Open store page
              </Btn>
            </div>
          </div>
        ) : (
          <Row
            title="Not matched yet"
            hint={
              kept.length
                ? 'No game on Steam was sure enough to use. Choose the right one below, or search by name.'
                : 'No game on Steam is matched yet. Search the store by name.'
            }
          />
        )}
      </Section>
      <div className="sh-pw__search">
        <Field
          label="Search the Steam store by name"
          value={asked ?? ''}
          placeholder={game.title}
          maxLength={200}
          onCommit={(text) => setAsked(text || null)}
        />
        <Btn tone="primary" onClick={() => setAsked(asked ?? game.title)}>
          Search
        </Btn>
      </div>
      {asked !== null && found.isPending ? (
        <p role="status" className="sh-pw__note">
          Searching…
        </p>
      ) : null}
      {found.isError ? (
        <p role="alert" className="sh-pw__error">
          Steam’s store could not be searched. Try again in a moment.
        </p>
      ) : null}
      {results.length ? (
        <div
          className="sh-pw__cands"
          role="group"
          aria-label={asked !== null ? 'Search results' : 'Close matches'}
        >
          {results.map((candidate) => (
            <button
              key={candidate.appId}
              type="button"
              className="sh-pw__cand"
              data-on={candidate.appId === linked?.appId || undefined}
              disabled={link.isPending}
              aria-label={`Use ${candidate.title}`}
              onClick={() => link.mutate(candidate)}
            >
              <Picture candidate={candidate} />
              <b>{candidate.title}</b>
              <span>
                {candidate.appId === linked?.appId
                  ? 'In use'
                  : closeness(candidate.score)}
              </span>
            </button>
          ))}
        </div>
      ) : asked !== null && found.isSuccess ? (
        <p className="sh-pw__note">Nothing on Steam goes by that name.</p>
      ) : null}
      {link.isError ? (
        <p role="alert" className="sh-pw__error">
          That game’s pictures could not be used. Try again in a moment.
        </p>
      ) : null}
      <Section label="Matching">
        <Row
          title="Don’t match this game"
          hint="Keep only what you set by hand. Nothing is looked up for it on its own."
        >
          <Toggle
            label="Don’t match this game"
            on={skipped.data ?? false}
            disabled={skip.isPending}
            onChange={(on) => skip.mutate(on)}
          />
        </Row>
      </Section>
    </Pane>
  )
}
