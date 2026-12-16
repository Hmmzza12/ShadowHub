import type { StoreCandidate } from '@/lib/art-match-ipc'

/** "Resident Evil 2 (2019)", or the title alone when the year is not known. */
export function withYear(candidate: Pick<StoreCandidate, 'title' | 'year'>) {
  return candidate.year
    ? `${candidate.title} (${candidate.year})`
    : candidate.title
}
