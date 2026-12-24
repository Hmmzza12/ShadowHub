import { useQuery } from '@tanstack/react-query'
import { cloudIpc } from '@/lib/cloud-ipc'
import { saveIpc, type SaveJob, type SaveView } from '@/lib/save-ipc'
import { useMissingFolders } from './missing-folders'

const UNFINISHED = ['prepared', 'applying', 'needs_recovery']

/** A restore that stopped halfway, or that still has to be looked at. */
export function isUnfinished(job: SaveJob) {
  return UNFINISHED.includes(job.state) || !!job.errorCode
}

/**
 * What can be said about one game's backups. Only `safe` may be called safe or protected:
 * - `gone`: its save folder can't be found.
 * - `unfinished`: a restore of it did not finish.
 * - `skipped`: its last backup was not made, because the saves are over the size limit.
 * - `waiting`: a folder it is backed up from has no copy yet.
 * - `off`: the person switched its backups off; the copies made before are kept.
 */
export type GameSavesState =
  'safe' | 'gone' | 'unfinished' | 'skipped' | 'waiting' | 'off'

/** Every game with a save folder, and its state. The one answer behind every general claim about saves. */
export function gameSavesStates(
  view: Pick<SaveView, 'profiles' | 'jobs' | 'sizeSkips'>,
  missing: ReadonlySet<string>,
): Map<string, GameSavesState> {
  const states = new Map<string, GameSavesState>()
  for (const gameId of new Set(view.profiles.map((p) => p.profile.gameId))) {
    const own = view.profiles.filter((p) => p.profile.gameId === gameId)
    const active = own.filter((p) => p.profile.active)
    const has = (list: { profileId: string }[], among = active) =>
      list.some((item) => among.some((p) => p.profile.id === item.profileId))
    states.set(
      gameId,
      missing.has(gameId)
        ? 'gone'
        : has(view.jobs.filter(isUnfinished), own)
          ? 'unfinished'
          : !active.length
            ? 'off'
            : has(view.sizeSkips ?? [])
              ? 'skipped'
              : active.every((p) =>
                    p.history.some((copy) => copy.state === 'available'),
                  )
                ? 'safe'
                : 'waiting',
    )
  }
  return states
}

/** How many games are in each state. `inUse` leaves out the ones switched off. */
export function countSaves(states: ReadonlyMap<string, GameSavesState>) {
  const count = {
    safe: 0,
    gone: 0,
    unfinished: 0,
    skipped: 0,
    waiting: 0,
    off: 0,
  }
  for (const state of states.values()) count[state] += 1
  return { ...count, inUse: states.size - count.off }
}

export type SavesCount = ReturnType<typeof countSaves>

/** Why not every game is protected, in words: the sidebar and Settings › Saves & backups say the same. */
export function notProtected(count: SavesCount): string[] {
  return [
    count.gone
      ? `${count.gone} save ${count.gone === 1 ? 'folder' : 'folders'} missing`
      : null,
    count.unfinished
      ? `${count.unfinished} ${count.unfinished === 1 ? 'restore' : 'restores'} not finished`
      : null,
    count.skipped ? `${count.skipped} over the size limit` : null,
  ].filter((part) => part !== null)
}

export interface SavesBadge {
  text: string
  tone: 'saves' | 'problem' | 'off'
}

/** The badge's words. "Saves safe" only when every game that is backed up really has its copy and no problem. */
export function savesBadge(
  view: Pick<SaveView, 'profiles' | 'jobs' | 'sizeSkips'>,
  missing: ReadonlySet<string>,
  conflict: boolean,
): SavesBadge {
  const count = countSaves(gameSavesStates(view, missing))
  const problem = (text: string): SavesBadge => ({ text, tone: 'problem' })
  const off = (text: string): SavesBadge => ({ text, tone: 'off' })
  if (count.gone)
    return problem(
      count.gone === 1 ? 'Save folder missing' : 'Save folders missing',
    )
  if (conflict) return problem('Save conflict')
  if (count.unfinished) return problem('Restore not finished')
  if (count.skipped)
    return problem(
      count.skipped === 1 ? 'Save backup skipped' : 'Save backups skipped',
    )
  const copies = view.profiles.some((p) =>
    p.history.some((copy) => copy.state === 'available'),
  )
  if (!copies) return off('No save backups yet')
  if (!count.inUse) return off('Save backups are off')
  if (count.waiting)
    return off(
      `${count.waiting} ${count.waiting === 1 ? 'game' : 'games'} not backed up yet`,
    )
  return { text: 'Saves safe', tone: 'saves' }
}

/** Shadow Mode's badge, on every screen and in the quick menu. Nothing is claimed until it is known. */
export function useSavesBadge(): SavesBadge | null {
  const missing = useMissingFolders()
  const saves = useQuery({
    queryKey: ['saves', 'view', 'all'],
    queryFn: () => saveIpc.view(null),
    refetchInterval: 30_000,
    retry: false,
  })
  const cloud = useQuery({
    queryKey: ['cloud', 'view'],
    queryFn: cloudIpc.view,
    retry: false,
    staleTime: 30_000,
  })
  if (!saves.data)
    return saves.isError
      ? { text: 'Save backups can’t be read', tone: 'problem' }
      : null
  if (!missing) return null
  return savesBadge(
    saves.data,
    new Set(missing.filter((m) => m.active).map((m) => m.gameId)),
    (cloud.data?.bindings ?? []).some((b) => b.state === 'conflict'),
  )
}
