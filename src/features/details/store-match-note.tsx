import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Button } from '@/components/feedback/button'
import { refreshFor } from '@/lib/app-events'
import { artMatchIpc, type StoreCandidate } from '@/lib/art-match-ipc'
import type { LibraryItem } from '@/lib/ipc'
import {
  MatchPicture,
  StoreMatchStep,
} from '@/features/library/store-match-step'
import { useStoreMatch } from './details-data'
import { withYear } from './store-match-words'
import './store-match-note.css'

/**
 * Which Steam game this game is, on its page: a question when the look-up was not sure ("Is this … ? Yes / Pick
 * another / Not on Steam"), else one line saying what the page's information comes from, with "Not this game?". Games
 * from Steam itself and emulated games show nothing.
 */
export function StoreMatchNote({ game }: { game: LibraryItem }) {
  const client = useQueryClient()
  const match = useStoreMatch(game.id)
  const [picking, setPicking] = useState(false)
  const changed = () => {
    setPicking(false)
    void refreshFor(client, 'store-match')
  }
  const yes = useMutation({
    mutationFn: (candidate: StoreCandidate) =>
      artMatchIpc.link(
        game.id,
        candidate.appId,
        candidate.title,
        candidate.image,
      ),
    onSuccess: changed,
  })
  const never = useMutation({
    mutationFn: () => artMatchIpc.setSkipped(game.id, true),
    onSuccess: changed,
  })
  const data = match.data
  if (!data) return null
  const busy = yes.isPending || never.isPending
  const asked = data.state === 'unsure' ? data.suggestion : null
  const linked =
    data.state === 'auto' || data.state === 'user' ? data.linked : null
  if (!asked && !linked && data.state !== 'nothing') return null

  const picker = picking ? (
    <div className="sh-match__picker">
      <StoreMatchStep
        gameId={game.id}
        title={game.title}
        linkedAppId={linked?.appId ?? null}
        onChosen={changed}
      />
      <div className="sh-match__actions">
        <Button
          variant="secondary"
          disabled={busy}
          onClick={() => never.mutate()}
        >
          Not on Steam
        </Button>
        <Button variant="ghost" onClick={() => setPicking(false)}>
          Cancel
        </Button>
      </div>
    </div>
  ) : null
  const error =
    yes.isError || never.isError ? (
      <p role="alert" className="sh-match__error">
        That could not be saved. Try again in a moment.
      </p>
    ) : null

  if (asked)
    return (
      <section className="sh-match sh-match--ask" aria-label="Store match">
        {picking ? (
          picker
        ) : (
          <div className="sh-match__ask">
            <MatchPicture candidate={asked} />
            <div className="sh-match__text">
              <strong>Is this {withYear(asked)}?</strong>
              <span>
                With the right Steam game, this page gets its description, news
                and achievements.
              </span>
            </div>
            <div className="sh-match__actions">
              <Button
                variant="primary"
                disabled={busy}
                onClick={() => yes.mutate(asked)}
              >
                Yes
              </Button>
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() => setPicking(true)}
              >
                Pick another
              </Button>
              <Button
                variant="ghost"
                disabled={busy}
                onClick={() => never.mutate()}
              >
                Not on Steam
              </Button>
            </div>
          </div>
        )}
        {error}
      </section>
    )
  return (
    <section className="sh-match" aria-label="Store match">
      <p className="sh-match__line">
        {linked ? (
          <>
            Info from Steam: <b>{withYear(linked)}</b>
            {data.state === 'auto' ? ' · matched automatically' : ''}
          </>
        ) : (
          'No Steam page found for this game.'
        )}{' '}
        <button
          type="button"
          className="sh-match__link"
          aria-expanded={picking}
          onClick={() => setPicking((open) => !open)}
        >
          {linked
            ? data.state === 'auto'
              ? 'Not this game?'
              : 'Change'
            : 'Search Steam'}
        </button>
      </p>
      {picker}
      {error}
    </section>
  )
}
