import { useState, type FormEvent } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { Button } from '@/components/feedback/button'
import type { AchievementDetails } from '@/lib/achievement-ipc'
import { raIpc, raMatchQuery, raMatchWords } from '@/lib/ra-ipc'

/**
 * The match line under an emulator game's RetroAchievements list, the reminder that unlocks need
 * RetroAchievements turned on inside the emulator, and "Change match…".
 */
export function RaMatchLine({
  gameId,
  onPick,
}: {
  gameId: string
  onPick: () => void
}) {
  const match = useQuery({
    queryKey: raMatchQuery(gameId),
    queryFn: () => raIpc.match(gameId),
    retry: false,
  })
  const words = raMatchWords(match.data)
  // Matched to a game: the emulator reminder applies. Not matched: the page already says there's no set.
  const matched =
    match.data?.method === 'hash' ||
    match.data?.method === 'name' ||
    match.data?.method === 'user'
  return (
    <div className="ach-ra">
      <p className="ach-note">
        {words ?? 'Listed under another name on RetroAchievements?'}
        {match.data?.method === 'name'
          ? ' Discs are matched by name and system. Wrong game or wrong region?'
          : ''}{' '}
        <button type="button" className="ach-link" onClick={onPick}>
          Change match…
        </button>
      </p>
      {matched ? (
        <p className="ach-note">
          Unlocks only count if RetroAchievements is turned on inside the
          emulator and you’re signed in there with the same account.{' '}
          <button
            type="button"
            className="ach-link"
            onClick={() => void raIpc.openEmulatorsPage()}
          >
            How to ↗
          </button>
        </p>
      ) : null}
    </div>
  )
}

/**
 * "Change match…": searches RetroAchievements' games for this game's system (from the list kept on this
 * PC), "find it on its own" and "no RetroAchievements set". The person's pick always wins.
 */
export function RaMatchPicker({
  gameId,
  title,
  onDone,
}: {
  gameId: string
  title: string
  /** Closes the picker; with the game's achievements read again after a pick. */
  onDone: (details: AchievementDetails | null) => void
}) {
  const [query, setQuery] = useState(title)
  const [asked, setAsked] = useState(title)
  const [choice, setChoice] = useState<string>('')
  const results = useQuery({
    queryKey: ['retroachievements', 'search', gameId, asked],
    queryFn: () => raIpc.search(gameId, asked),
    enabled: asked.trim().length > 0,
    retry: false,
  })
  const save = useMutation({
    mutationFn: (picked: string) => raIpc.choose(gameId, picked),
    onSuccess: (details) => onDone(details),
  })
  const search = (event: FormEvent) => {
    event.preventDefault()
    setChoice('')
    setAsked(query.trim())
  }
  const found = results.data ?? []
  const picked = choice || (found[0] ? String(found[0].id) : '')
  return (
    <div
      className="ach-pick"
      role="group"
      aria-label="Change RetroAchievements match"
    >
      <form className="ach-pick__search" onSubmit={search}>
        <label className="ach-pick__field">
          Game name
          <input
            className="sh-input"
            value={query}
            maxLength={120}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <Button type="submit" variant="secondary" disabled={!query.trim()}>
          Search
        </Button>
      </form>
      {found.length ? (
        <label className="ach-pick__field">
          RetroAchievements game
          <select
            value={picked}
            disabled={save.isPending}
            onChange={(event) => setChoice(event.target.value)}
          >
            {found.map((game) => (
              <option key={game.id} value={game.id}>
                {game.title} · {game.achievements} achievements
              </option>
            ))}
          </select>
        </label>
      ) : null}
      <p className="ach-pick__note" role="status">
        {results.isPending && asked.trim()
          ? 'Searching…'
          : results.isError
            ? results.error instanceof Error
              ? results.error.message
              : String(results.error)
            : !found.length
              ? 'No RetroAchievements game of this system has those words.'
              : 'Only games of this game’s system are listed.'}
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
          disabled={save.isPending || !picked}
          onClick={() => save.mutate(picked)}
        >
          {save.isPending ? 'Reading…' : 'Use this'}
        </Button>
        <Button
          variant="ghost"
          disabled={save.isPending}
          onClick={() => save.mutate('auto')}
        >
          Match on its own
        </Button>
        <Button
          variant="ghost"
          disabled={save.isPending}
          onClick={() => save.mutate('none')}
        >
          No RetroAchievements set
        </Button>
        <Button variant="ghost" onClick={() => onDone(null)}>
          Cancel
        </Button>
      </div>
    </div>
  )
}
