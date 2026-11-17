import { formatPlaytime } from '@/components/library/game-text'
import type { LibraryItem } from '@/lib/ipc'
import type { GameFacts } from './details-data'

export type RingKey = 'achievements' | 'played' | 'beat'
export type RingTone = 'accent' | 'saves' | 'warning'

export interface RingSpec {
  key: RingKey
  /** 0–1; 0 draws the track only. */
  ratio: number
  value: string
  label: string
  note: string
  tone: RingTone
}

/**
 * The three rings for a game: achievements unlocked, time played against the main story, and the
 * time to beat. A ring SHADOW HUB cannot know (no achievements from the store, no time to beat)
 * is left out rather than shown empty; play time is always known (it may be none yet).
 */
export function gameRings(
  game: Pick<
    LibraryItem,
    'playedMs' | 'achievementTotal' | 'achievementUnlocked'
  >,
  facts: Pick<GameFacts, 'completion'> | null,
  achievements?: { unlocked: number; total: number } | null,
): RingSpec[] {
  const total = achievements?.total ?? game.achievementTotal ?? 0
  const unlocked = achievements?.unlocked ?? game.achievementUnlocked ?? 0
  const played = game.playedMs ?? 0
  const mainMinutes = facts?.completion?.mainMinutes
  const main = mainMinutes ? mainMinutes * 60_000 : 0
  const rings: RingSpec[] = [
    {
      key: 'achievements',
      ratio: total ? unlocked / total : 0,
      value: total ? `${Math.round((unlocked / total) * 100)}%` : '—',
      label: 'Achievements',
      note: total ? `${unlocked} of ${total}` : 'None yet',
      tone: 'accent',
    },
    {
      key: 'played',
      ratio: main ? played / main : 0,
      value: played ? formatPlaytime(played) : '—',
      label: 'Played',
      note: !played
        ? 'Not played yet'
        : !main
          ? 'On this PC'
          : played >= main
            ? 'Beyond the story'
            : `of ~${formatPlaytime(main)}`,
      tone: 'saves',
    },
    {
      key: 'beat',
      ratio: main ? 1 : 0,
      value: main ? formatPlaytime(main) : '—',
      label: 'Time to beat',
      note: main ? facts!.completion!.source : 'Not known yet',
      tone: 'warning',
    },
  ]
  return rings.filter(
    (ring) =>
      (ring.key !== 'achievements' || total > 0) &&
      (ring.key !== 'beat' || main > 0),
  )
}
