import { gamesOf } from '@/components/library/game-text'
import type { AchievementDetails, AchievementItem } from '@/lib/achievement-ipc'

export type Filter = 'all' | 'unlocked' | 'locked' | 'rare' | 'hidden'
export type Sort = 'rarest' | 'newest' | 'name' | 'default'

export const FILTERS: Filter[] = ['all', 'unlocked', 'locked', 'rare', 'hidden']
export const SORTS: [Sort, string][] = [
  ['rarest', 'Rarest first'],
  ['newest', 'Newest unlock first'],
  ['name', 'A to Z'],
  ['default', 'Provider order'],
]

/** Steam's local-files provider: it costs nothing to read, so a game's page reads it when it opens. */
export const LOCAL_STEAM_PROVIDER = 'steam-local-achievements'
/** Steam's list read with the person's own key. */
export const KEYED_STEAM_PROVIDER = 'steam-achievements'
/** Steam's public list through SHADOW HUB's Cloud: what there is to unlock, without a key. */
export const PUBLIC_STEAM_PROVIDER = 'steam-public-list'

/** Custom achievements have no rarity: no Rare filter, no rarity sort, and their own order by name. */
export function filtersFor(data: Pick<AchievementDetails, 'mode'>): Filter[] {
  return data.mode === 'custom'
    ? FILTERS.filter((filter) => filter !== 'rare')
    : FILTERS
}
export function sortsFor(
  data: Pick<AchievementDetails, 'mode'>,
): [Sort, string][] {
  return data.mode === 'custom'
    ? [
        ['default', 'My order'],
        ['newest', 'Newest unlock first'],
        ['name', 'A to Z'],
      ]
    : SORTS
}

/** "Manual" or "Custom" for an unlock the person ticked, else nothing (it is not an official one). */
export function byHandTag(item: Pick<AchievementItem, 'evidenceKind'>) {
  return item.evidenceKind === 'manual'
    ? 'By you'
    : item.evidenceKind === 'custom'
      ? 'Custom'
      : null
}

/** Whether the person may tick this one: theirs, or not unlocked by Steam's own evidence. */
export function canTickItem(
  data: Pick<AchievementDetails, 'canTick'>,
  item: Pick<AchievementItem, 'evidenceKind' | 'state'>,
) {
  return data.canTick && (item.state !== 'unlocked' || byHandTag(item) !== null)
}

/**
 * The game is matched to a Steam app it is not in the library of, and only the Steam key can list it: this
 * build has no public list. Where it has one, a key is not what is missing, and the page says what is.
 */
export function needsSteamKey(
  data: Pick<
    AchievementDetails,
    'steamAppId' | 'inSteamLibrary' | 'steamKey' | 'items'
  > &
    Partial<Pick<AchievementDetails, 'providers'>>,
) {
  return (
    data.steamAppId !== null &&
    !data.inSteamLibrary &&
    !data.steamKey &&
    data.items.length === 0 &&
    !data.providers?.some((provider) => provider.id === PUBLIC_STEAM_PROVIDER)
  )
}

/** A game outside the Steam library with no list at all can have achievements of the person's own. */
export function canCreateCustom(
  data: Pick<AchievementDetails, 'mode' | 'inSteamLibrary' | 'items'>,
) {
  return (
    data.mode === 'custom' || (!data.inSteamLibrary && data.items.length === 0)
  )
}

/** The sentence for a game that needs the key (Round 3A). */
export const NEEDS_KEY =
  "Add your Steam API key in Settings to load this game's official achievement list."

/** An achievement is "rare" when this share of players or fewer have it. */
export const RARE_UNDER = 10

export const FILTER_LABELS: Record<Filter, string> = {
  all: 'All',
  unlocked: 'Unlocked',
  locked: 'Locked',
  rare: 'Rare',
  hidden: 'Hidden',
}

export function isRare(item: AchievementItem) {
  return item.globalPercent !== null && item.globalPercent <= RARE_UNDER
}

/** A hidden achievement shows nothing about itself until it is unlocked. */
export function isConcealed(item: AchievementItem) {
  return item.hidden && item.state !== 'unlocked'
}

export function matches(item: AchievementItem, filter: Filter) {
  if (filter === 'unlocked') return item.state === 'unlocked'
  if (filter === 'locked') return item.state === 'locked'
  if (filter === 'hidden') return item.hidden
  if (filter === 'rare') return isRare(item)
  return true
}

export function countFilters(items: AchievementItem[]) {
  return Object.fromEntries(
    FILTERS.map((filter) => [
      filter,
      items.filter((item) => matches(item, filter)).length,
    ]),
  ) as Record<Filter, number>
}

/** Rarest first puts the lowest share of players first; unknown rarity goes last. */
export function sorted(items: AchievementItem[], sort: Sort) {
  if (sort === 'default') return items
  const list = [...items]
  if (sort === 'rarest')
    list.sort(
      (a, b) =>
        (a.globalPercent ?? Infinity) - (b.globalPercent ?? Infinity) ||
        a.name.localeCompare(b.name),
    )
  else if (sort === 'newest')
    list.sort((a, b) => (b.unlockedAt ?? -1) - (a.unlockedAt ?? -1))
  else list.sort((a, b) => a.name.localeCompare(b.name))
  return list
}

export interface AchievementSummary {
  total: number
  unlocked: number
  /** 0 to 1. */
  ratio: number
  /** When the newest unlock happened, if any carries a time. */
  lastUnlockedAt: number | null
  /** The unlocked achievement the fewest players have, when rarity is known. */
  rarest: AchievementItem | null
  /** The locked, visible achievement most players have: the likely next one. */
  next: AchievementItem | null
  /** Points unlocked of the total, and in hardcore, when the list has points. */
  points: { unlocked: number; total: number; hardcore: number } | null
}

export function summarize(items: AchievementItem[]): AchievementSummary {
  const unlockedItems = items.filter((item) => item.state === 'unlocked')
  const times = unlockedItems
    .map((item) => item.unlockedAt)
    .filter((at): at is number => at !== null && at > 0)
  const withRarity = unlockedItems.filter((item) => item.globalPercent !== null)
  const rarest =
    [...withRarity].sort((a, b) => a.globalPercent! - b.globalPercent!)[0] ??
    null
  const next =
    items
      .filter(
        (item) =>
          item.state !== 'unlocked' &&
          !item.hidden &&
          item.globalPercent !== null,
      )
      .sort((a, b) => b.globalPercent! - a.globalPercent!)[0] ?? null
  return {
    total: items.length,
    unlocked: unlockedItems.length,
    ratio: items.length ? unlockedItems.length / items.length : 0,
    lastUnlockedAt: times.length ? Math.max(...times) : null,
    rarest,
    next,
    points: items.some((item) => item.points !== null)
      ? {
          total: items.reduce((sum, item) => sum + (item.points ?? 0), 0),
          unlocked: unlockedItems.reduce(
            (sum, item) => sum + (item.points ?? 0),
            0,
          ),
          hardcore: items
            .filter((item) => item.hardcoreUnlockedAt !== null)
            .reduce((sum, item) => sum + (item.points ?? 0), 0),
        }
      : null,
  }
}

/** Where the achievements come from, in a few words, for the header ("Steam", "read from this PC"). */
export function sourceWords(
  data: Pick<
    AchievementDetails,
    'providerId' | 'providerName' | 'providerKind' | 'mode'
  > &
    Partial<Pick<AchievementDetails, 'items'>>,
): [string, string] {
  if (data.mode === 'custom') return ['Custom', 'achievements you made']
  if (data.providerId === 'achievement-files')
    return ['Local achievement files', 'read from this PC']
  // Steam's unlocks stay Steam's, beside the ones ticked by hand.
  const byHand = data.items?.some((item) => item.evidenceKind === 'manual')
  const bySteam = data.items?.some(
    (item) => item.state === 'unlocked' && byHandTag(item) === null,
  )
  const steam = isSteamList(data.providerId)
  if (!steam && data.providerId && data.mode !== 'manual') {
    const name = data.providerName ?? 'Unknown'
    if (byHand) return [name, `${name}’s unlocks, and yours`]
    if (data.providerId === RPCS3_PROVIDER)
      return [name, 'trophy files on this PC']
  }
  if (bySteam && (byHand || data.mode === 'manual'))
    return ['Steam list', 'Steam’s unlocks, and yours']
  if (data.mode === 'manual') return ['Steam list', 'tracked by you']
  if (data.providerId === LOCAL_STEAM_PROVIDER)
    return ['Steam', 'read from this PC']
  if (data.providerId === 'steam-achievements')
    return ['Steam', 'with your Steam key']
  if (data.providerId === PUBLIC_STEAM_PROVIDER)
    return ['Steam list', 'your unlocks not read yet']
  if (data.providerKind === 'local')
    return [data.providerName ?? 'Local pack', 'a local pack on this PC']
  return [data.providerName ?? 'Unknown', 'official']
}

const RPCS3_PROVIDER = 'rpcs3-trophies'

function isSteamList(providerId: string | null) {
  return (
    providerId === 'steam-achievements' ||
    providerId === LOCAL_STEAM_PROVIDER ||
    providerId === PUBLIC_STEAM_PROVIDER
  )
}

/** The one real reason there is nothing to show, never "0 / 0". */
export function emptyReason(
  data: AchievementDetails,
  store?: string | null,
): string {
  if (needsSteamKey(data)) return NEEDS_KEY
  // The game's own source says why (RPCS3 not found, turned off): that source's own words.
  if (
    !data.providerId &&
    data.providers.some(
      (provider) =>
        provider.message === data.message &&
        provider.availability !== 'available' &&
        provider.availability !== 'degraded',
    )
  )
    return data.message
  // The game's own source read it and has none (RetroAchievements: no set yet), or couldn't read it: its
  // own words, which start with its name.
  if (
    !data.items.length &&
    data.providers.some(
      (provider) =>
        (provider.availability === 'available' ||
          provider.availability === 'degraded') &&
        data.message.startsWith(`${provider.name} `),
    )
  )
    return data.message
  if (!data.providerId)
    return store
      ? `Achievements for ${gamesOf(store)} aren't available yet.`
      : "Achievements aren't available for this game's store yet."
  if (data.sync?.errorMessage) return data.sync.errorMessage
  // A read that never finished (the app was closed) says nothing about the game either.
  if (!data.sync?.lastAttemptAt || data.sync.state === 'running')
    return 'Achievements have not been read for this game yet.'
  return 'This game has no achievements, or its store has not shared any.'
}

export function formatPercent(value: number) {
  return `${value.toLocaleString(undefined, { maximumFractionDigits: 1 })}%`
}

const GRADES = ['platinum', 'gold', 'silver', 'bronze'] as const

/** Trophies per grade, unlocked of total (PLATINUM 0/1 · GOLD 1/5 …); empty when the list has no grades. */
export function gradeCounts(items: Pick<AchievementItem, 'grade' | 'state'>[]) {
  return GRADES.map((grade) => {
    const of = items.filter((item) => item.grade === grade)
    return {
      grade,
      total: of.length,
      unlocked: of.filter((item) => item.state === 'unlocked').length,
    }
  }).filter((grade) => grade.total > 0)
}
