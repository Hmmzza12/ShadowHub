import { useMutation, useQueryClient } from '@tanstack/react-query'
import { couchIpcFree } from '@/features/artwork/desktop-switch'
import { useStoreMatch } from '@/features/details/details-data'
import { withYear } from '@/features/details/store-match-words'
import { refreshFor } from '@/lib/app-events'
import { artMatchIpc, type StoreCandidate } from '@/lib/art-match-ipc'
import { tvModal } from './tv-modal-store'

/**
 * Shadow Mode: "Which game is this?" on the page of a game whose Steam match is not sure. A asks the desktop's question:
 * yes, pick another (which needs a keyboard, so the desktop), or not on Steam. Nothing shows for any other game.
 */
export function TvStoreMatch({ gameId }: { gameId: string }) {
  const client = useQueryClient()
  const match = useStoreMatch(gameId)
  const answer = useMutation({
    mutationFn: async (candidate: StoreCandidate | null) => {
      if (candidate)
        await artMatchIpc.link(
          gameId,
          candidate.appId,
          candidate.title,
          candidate.image,
        )
      else await artMatchIpc.setSkipped(gameId, true)
    },
    onSuccess: () => void refreshFor(client, 'store-match'),
  })
  const asked = match.data?.state === 'unsure' ? match.data.suggestion : null
  if (!asked) return null
  const ask = async () => {
    const choice = await tvModal.pick({
      title: `Is this ${withYear(asked)}?`,
      body: 'With the right Steam game, this page gets its description, news and achievements.',
      options: [
        { id: 'yes', label: 'Yes, this is it' },
        {
          id: 'another',
          label: 'Pick another',
          hint: 'Searching needs a keyboard: this opens the desktop',
        },
        {
          id: 'none',
          label: 'Not on Steam',
          hint: 'It will not be asked again',
        },
      ],
    })
    if (choice === 'yes') answer.mutate(asked)
    else if (choice === 'none') answer.mutate(null)
    else if (choice === 'another') couchIpcFree()
  }
  return (
    <button
      type="button"
      className="tv-button"
      disabled={answer.isPending}
      onClick={() => void ask()}
    >
      Which game is this?
    </button>
  )
}
