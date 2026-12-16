import type { IconName } from '@/components/icons'

/** The built-in icons a custom achievement can use (the same list the backend accepts). */
export const BUILTIN_ICONS: readonly IconName[] = [
  'trophy',
  'star',
  'heart',
  'shield',
  'clock',
  'puzzle',
  'check',
  'pad',
  'moon',
  'cloud',
  'pin',
  'layers',
  'lock',
  'chart',
  'play',
  'user',
]

/** A date input's value (local day) for a time in ms. */
export function dayValue(at: number) {
  const date = new Date(at)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** This time of day, that many days ago. */
export function daysAgo(days: number) {
  return Date.now() - days * 86_400_000
}

/** The time in ms for a date input's value, at noon local time (null when empty or invalid). */
export function dayTime(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!match) return null
  const at = new Date(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]),
    12,
  ).getTime()
  return Number.isFinite(at) ? at : null
}
