import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { unlinked } from '@/components/library/game-text'
import { closeness } from '@/features/library/match-words'
import {
  MatchPicture,
  StoreMatchStep,
} from '@/features/library/store-match-step'
import { artMatchIpc } from '@/lib/art-match-ipc'
import type { LibraryItem } from '@/lib/ipc'
import { Btn, Pane, Row, Section, Toggle } from './properties-kit'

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
  const kept = match.data?.candidates ?? []
  return (
    <Pane title="Store match" description={description}>
      <Section label="Matched game">
        {linked ? (
          <div className="sh-pw__row">
            <span className="sh-pw__match-art">
              <MatchPicture candidate={linked} />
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
      <StoreMatchStep
        gameId={game.id}
        title={game.title}
        linkedAppId={linked?.appId ?? null}
      />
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
