import { invoke } from '@tauri-apps/api/core'

export interface StatsLongest {
  gameId: string
  title: string
  ms: number
  startedAt: number
}

export interface StatsPlayed {
  gameId: string
  title: string
  coverId: string | null
  ms: number
}

export interface StatsBucket {
  /** 1-12 for a year, 1-31 for a month, the year itself for all time. */
  key: number
  ms: number
}

export interface StatsStore {
  storeId: string
  label: string
  ms: number
}

export interface StatsView {
  period: 'month' | 'year' | 'all'
  year: number
  playedMs: number
  /** All time only: play the stores report that no recorded session covers ("incl. Steam"). */
  storeExtraMs: number
  previousMs: number | null
  gamesPlayed: number
  firstTime: number
  completed: number
  completedPrevious: number | null
  longest: StatsLongest | null
  buckets: StatsBucket[]
  mostPlayed: StatsPlayed[]
  byStore: StatsStore[]
  stores: number
  /** Years with recorded play, newest first. */
  years: number[]
}

export interface DiskGame {
  gameId: string
  title: string
  coverId: string | null
  bytes: number
  drive: string | null
  lastPlayedAt: number | null
}

export interface DiskDrive {
  drive: string
  totalBytes: number | null
  freeBytes: number | null
  gamesBytes: number
  /** The drive's name in File Explorer, when it has one. */
  label?: string | null
}

export interface DiskView {
  drives: DiskDrive[]
  games: DiskGame[]
  unknown: number
  ownBytes: number | null
  /** The log files' part of that. */
  logsBytes?: number | null
}

/** The picture cache (covers, backgrounds, achievement icons). */
export interface PictureUsage {
  pictures: number
  bytes: number
  /** The person's own images, which clearing never removes. */
  keptPictures: number
  keptBytes: number
}

export interface PicturesCleared {
  pictures: number
  bytes: number
}

export const statsIpc = {
  view: (period: StatsView['period'], year: number | null) =>
    invoke<StatsView>('stats_view', { period, year }),
  disk: (fresh: boolean) => invoke<DiskView>('disk_usage', { fresh }),
  pictures: () => invoke<PictureUsage>('picture_cache_usage'),
  clearPictures: () => invoke<PicturesCleared>('clear_picture_cache'),
}

/** "412 h", "3.5 h", "42 min": whole hours from ten up, one decimal under, minutes under an hour. */
export function hoursText(ms: number) {
  const minutes = Math.round(ms / 60_000)
  if (minutes < 60) return `${minutes} min`
  const hours = ms / 3_600_000
  return hours >= 10
    ? `${Math.round(hours).toLocaleString()} h`
    : `${hours.toLocaleString(undefined, { maximumFractionDigits: 1 })} h`
}

/** "1.4 GB", "820 MB": decimal units, as Windows shows drives. */
export function bytesText(bytes: number) {
  if (bytes >= 1e12) return `${(bytes / 1e12).toFixed(1)} TB`
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(bytes >= 1e10 ? 0 : 1)} GB`
  if (bytes >= 1e6) return `${Math.round(bytes / 1e6)} MB`
  return `${Math.max(1, Math.round(bytes / 1e3))} KB`
}

/** "6 h 12 min", "2 h", "40 min": one session's length, exact to the minute. */
export function durationText(ms: number) {
  const minutes = Math.max(1, Math.round(ms / 60_000))
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  if (hours === 0) return `${rest} min`
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`
}
