import { useQuery } from '@tanstack/react-query'
import { statsIpc, type StatsView } from '@/lib/stats-ipc'

export const MONTHS = 'JFMAMJJASOND'
export const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
]

export function useStats(
  period: StatsView['period'],
  year: number | null,
  enabled = true,
) {
  return useQuery({
    queryKey: ['stats', period, year],
    queryFn: () => statsIpc.view(period, year),
    enabled,
    retry: false,
  })
}

/** "+18% vs 2025": only when last year has recorded play. */
export function versus(view: StatsView) {
  if (view.period !== 'year' || !view.previousMs) return null
  const change = Math.round(
    ((view.playedMs - view.previousMs) / view.previousMs) * 100,
  )
  return `${change >= 0 ? '+' : '−'}${Math.abs(change)}% vs ${view.year - 1}`
}

export function bucketLabel(view: StatsView, key: number) {
  if (view.period === 'year') return MONTHS[key - 1] ?? String(key)
  return String(key)
}

/** The tallest bucket, in words: "September was your biggest". */
export function biggest(view: StatsView) {
  const top = [...view.buckets].sort((a, b) => b.ms - a.ms)[0]
  if (!top || top.ms <= 0) return null
  if (view.period === 'year')
    return `${MONTH_NAMES[top.key - 1]} was your biggest`
  if (view.period === 'all') return `${top.key} was your biggest`
  return `Day ${top.key} was your biggest`
}
