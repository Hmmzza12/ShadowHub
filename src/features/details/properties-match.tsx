import { useMutation, useQueryClient } from '@tanstack/react-query'
import { closeness } from '@/features/library/match-words'
import {
  MatchPicture,
  StoreMatchStep,
} from '@/features/library/store-match-step'
import { refreshFor } from '@/lib/app-events'
import { artMatchIpc, type StoreMatchState } from '@/lib/art-match-ipc'
import type { LibraryItem } from '@/lib/ipc'
import { useStoreMatch } from './details-data'
import { Btn, Pane, Row, Section } from './properties-kit'
import { withYear } from './store-match-words'

/** What an unmatched game's row says. */
const UNMATCHED: Partial<Record<StoreMatchState, [string, string]>> = {
  unsure: [
    'Not sure which game this is',
    'Something on Steam is close, but not the same title. Choose the right one below, or search by name.',
  ],
  nothing: [
    'Not found on Steam',
    'Nothing on Steam goes by this name. Search with another name, or say it is not on Steam.',
  ],
  none: [
    'Not on Steam',
    'You said this game is not on Steam, so nothing is looked up for it.',
  ],
  unchecked: [
    'Not looked up yet',
    'SHADOW HUB looks games up on Steam one at a time, and not while a game runs.',
  ],
}

/**
 * Store match (D96): which Steam game a game from another store, a folder, or added by hand is. Its description, news,
 * players and achievements come from there, and pictures where the game has none. A match made on its own says so and
 * can be changed or removed; a choice of the person's is never replaced.
 */
export function StoreMatchTab({ game }: { game: LibraryItem }) {
  const client = useQueryClient()
  const match = useStoreMatch(game.id)
  const refresh = () => void refreshFor(client, 'store-match')
  const skip = useMutation({
    mutationFn: (on: boolean) => artMatchIpc.setSkipped(game.id, on),
    onSettled: refresh,
  })
  const description =
    'Used for the description, news, players, achievements and missing pictures. Nothing is bought or installed.'
  const state = match.data?.state
  if (state === 'steam' || state === 'unsupported')
    return (
      <Pane title="Store match" description={description}>
        <Section>
          <Row
            title={game.sources.map((s) => s.sourceLabel).join(' and ')}
            hint={
              state === 'steam'
                ? 'This is a Steam game, so its information already comes from Steam.'
                : 'Emulated games are not matched to Steam.'
            }
          />
        </Section>
      </Pane>
    )
  const linked = match.data?.linked ?? null
  const [title, hint] = (state && UNMATCHED[state]) ?? ['Looking it up…', '']
  return (
    <Pane title="Store match" description={description}>
      <Section label="Matched game">
        {linked ? (
          <div className="sh-pw__row">
            <span className="sh-pw__match-art">
              <MatchPicture candidate={linked} />
            </span>
            <div className="sh-pw__rt">
              <div className="sh-pw__t">{withYear(linked)}</div>
              <div className="sh-pw__d">
                {state === 'user'
                  ? 'Chosen by you'
                  : `Matched automatically · ${closeness(linked.score).toLowerCase()}`}
              </div>
            </div>
            <div className="sh-pw__r">
              <Btn onClick={() => void artMatchIpc.openStorePage(linked.appId)}>
                Open store page
              </Btn>
              <Btn disabled={skip.isPending} onClick={() => skip.mutate(true)}>
                Remove
              </Btn>
            </div>
          </div>
        ) : (
          <Row title={title} hint={hint}>
            {state === 'none' ? (
              <Btn disabled={skip.isPending} onClick={() => skip.mutate(false)}>
                Look it up again
              </Btn>
            ) : state ? (
              <Btn disabled={skip.isPending} onClick={() => skip.mutate(true)}>
                Not on Steam
              </Btn>
            ) : null}
          </Row>
        )}
      </Section>
      <Section label={linked ? 'Change to another game' : 'Choose a game'}>
        <StoreMatchStep
          gameId={game.id}
          title={game.title}
          linkedAppId={linked?.appId ?? null}
        />
      </Section>
    </Pane>
  )
}
