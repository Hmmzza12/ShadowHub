import { invoke } from '@tauri-apps/api/core'

/** What the person thinks of a game and how far they got (Rate & progress, D99). Scores are in half points: 17 is 8.5. */
export interface Progress {
  dropped: boolean
  beatenAs: 'story' | 'story_sides' | 'full' | 'unknown' | null
  completionPct: number | null
  rating: number | null
  ratingStory: number | null
  ratingGameplay: number | null
  ratingLevelDesign: number | null
  ratingSideQuests: number | null
  ratedAt: number | null
  beatenAt: number | null
}

export interface ProgressInput {
  dropped: boolean
  beaten: boolean
  beatenAs: Progress['beatenAs']
  completionPct: number | null
  rating: number | null
  ratingStory: number | null
  ratingGameplay: number | null
  ratingLevelDesign: number | null
  ratingSideQuests: number | null
}

export interface ShelfGame {
  gameId: string
  title: string
  coverId: string | null
  rating: number | null
  beatenAs: Progress['beatenAs']
  beatenAt: number | null
}

export interface ProfileShelves {
  beaten: number
  hundred: number
  /** In half points (15.6 is 7.8). */
  averageRating: number | null
  topRated: ShelfGame[]
  recentlyBeaten: ShelfGame[]
  wantToPlay: ShelfGame[]
  wantToPlayTotal: number
}

export const progressIpc = {
  get: (gameId: string) => invoke<Progress>('progress_get', { gameId }),
  save: (gameId: string, input: ProgressInput) =>
    invoke<Progress>('progress_save', { gameId, input }),
  clear: (gameId: string) => invoke<void>('progress_clear', { gameId }),
  shelves: () => invoke<ProfileShelves>('progress_shelves'),
  /** Whether the first launch of a game moves it to Playing. */
  firstPlay: () => invoke<boolean>('progress_first_play'),
  setFirstPlay: (on: boolean) =>
    invoke<void>('progress_set_first_play', { on }),
}

/** Half points as the person reads them: 17 is "8.5", 16 is "8". */
export const scoreText = (halves: number | null) =>
  halves === null ? '–' : (halves / 2).toString()

/** A word for a score. */
export function scoreWord(halves: number | null) {
  if (halves === null) return ''
  const score = halves / 2
  if (score >= 10) return 'Masterpiece'
  if (score >= 9) return 'Excellent'
  if (score >= 8) return 'Great'
  if (score >= 7) return 'Good'
  if (score >= 5.5) return 'Okay'
  if (score >= 4) return 'Meh'
  if (score >= 2) return 'Poor'
  return 'Bad'
}
