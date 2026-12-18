import { useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { Button } from '@/components/feedback/button'
import type { AchievementDetails } from '@/lib/achievement-ipc'
import { rpcs3Ipc } from '@/lib/rpcs3-ipc'

const METHOD_WORDS: Record<string, string> = {
  title_id: 'Found by the game’s title id.',
  name: 'Found by the game’s name. Wrong game? Pick the right list.',
  user: 'You picked this list.',
  none: 'You said this game has no trophies.',
}

/**
 * "Choose trophy list…" on a PS3 game: the trophy lists RPCS3 keeps on this PC, "find it on its own"
 * and "no trophies". The person's pick always wins; nothing in RPCS3's folders is changed.
 */
export function TrophyListPicker({
  gameId,
  onDone,
}: {
  gameId: string
  /** Closes the picker; with the game's achievements read again after a pick. */
  onDone: (details: AchievementDetails | null) => void
}) {
  const lists = useQuery({
    queryKey: ['rpcs3', 'trophy-lists'],
    queryFn: rpcs3Ipc.trophyLists,
    retry: false,
  })
  const current = useQuery({
    queryKey: ['rpcs3', 'trophy-match', gameId],
    queryFn: () => rpcs3Ipc.trophyMatch(gameId),
    retry: false,
  })
  const initial =
    current.data?.method === 'user'
      ? (current.data.npCommId ?? 'auto')
      : current.data?.method === 'none'
        ? 'none'
        : 'auto'
  const [choice, setChoice] = useState<string | null>(null)
  const picked = choice ?? initial
  const save = useMutation({
    mutationFn: () => rpcs3Ipc.chooseTrophyList(gameId, picked),
    onSuccess: (details) => onDone(details),
  })
  return (
    <div className="ach-pick" role="group" aria-label="Choose trophy list">
      <label className="ach-pick__field">
        Trophy list
        <select
          value={picked}
          disabled={lists.isPending || save.isPending}
          onChange={(event) => setChoice(event.target.value)}
        >
          <option value="auto">Find it on its own</option>
          {(lists.data ?? []).map((list) => (
            <option key={list.id} value={list.id}>
              {list.title ? `${list.title} (${list.id})` : list.id}
            </option>
          ))}
          <option value="none">This game has no trophies</option>
        </select>
      </label>
      <p className="ach-pick__note" role="status">
        {lists.isError
          ? 'RPCS3’s trophy lists could not be read.'
          : lists.data && !lists.data.length
            ? 'RPCS3 has no trophy lists on this PC yet. Play the game once in RPCS3.'
            : current.data?.method
              ? METHOD_WORDS[current.data.method]
              : 'Not matched yet.'}
      </p>
      {save.isError ? (
        <p className="ach-pick__note" role="alert">
          {save.error instanceof Error
            ? save.error.message
            : String(save.error)}
        </p>
      ) : null}
      <div className="ach-pick__actions">
        <Button
          variant="primary"
          disabled={save.isPending || lists.isPending}
          onClick={() => save.mutate()}
        >
          {save.isPending ? 'Reading…' : 'Use this'}
        </Button>
        <Button variant="ghost" onClick={() => onDone(null)}>
          Cancel
        </Button>
      </div>
    </div>
  )
}
