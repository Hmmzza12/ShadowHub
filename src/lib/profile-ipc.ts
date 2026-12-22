import { invoke } from '@tauri-apps/api/core'

/** What the round picture shows: the person's initial on a colour, an image file, or a game's icon or cover. */
export type AvatarKind = 'initials' | 'image' | 'game_icon' | 'game_cover'
export type BannerKind = 'none' | 'game' | 'image'
/** A colour of the current theme (never a fixed colour), so the avatar follows the theme. */
export type AvatarColor =
  'accent' | 'saves' | 'warning' | 'problems' | 'neutral'

export const AVATAR_COLORS: readonly AvatarColor[] = [
  'accent',
  'saves',
  'warning',
  'problems',
  'neutral',
]

export const AVATAR_COLOR_NAMES: Record<AvatarColor, string> = {
  accent: 'Accent',
  saves: 'Blue',
  warning: 'Amber',
  problems: 'Coral',
  neutral: 'Grey',
}

export const NAME_LIMIT = 32
export const BIO_LIMIT = 120

export interface ProfileShowcaseGame {
  gameId: string
  title: string
  coverId: string | null
  playedMs: number
  achievementUnlocked: number
  achievementTotal: number
  /** "manual" and "custom" counts are ticked by the person, never official. */
  achievementSource: 'official' | 'local' | 'manual' | 'custom' | null
}

/** " · Manual" or " · Custom" after counts the person ticked themselves, else nothing. */
export function byHandSuffix(
  source: 'official' | 'local' | 'manual' | 'custom' | null | undefined,
) {
  return source === 'manual'
    ? ' · Manual'
    : source === 'custom'
      ? ' · Custom'
      : ''
}

/** Only real figures: hours (the Stats page's own, Steam's included), games, completed, achievements. */
export interface ProfileStats {
  hoursMs: number
  games: number
  completed: number
  achievementsUnlocked: number
  /** How many of those the person ticked themselves (manual tracking or their own). */
  achievementsByHand: number
}

export interface RarestAchievement {
  gameId: string
  gameTitle: string
  name: string
  iconPath: string | null
  /** The share of players that unlocked it, in percent. */
  percent: number
  /** STEAM, RA, RPCS3, LOCAL or BY YOU: the tag the game's own list gives it. */
  source?: string | null
}

export interface ProfileView {
  /** The name the person chose; null while none is set. */
  name: string | null
  /** One line under the name, up to 120 characters. */
  bio: string | null
  /** The three rarest achievements the person has unlocked; empty when none has a figure. */
  rarest: RarestAchievement[]
  avatar: {
    kind: AvatarKind
    color: AvatarColor
    gameId: string | null
    /** The game's own icon or cover, as the library holds it now. */
    artId: string | null
    /** Changes whenever the picture does, so a new image is asked for again. */
    version: number
  }
  banner: {
    kind: BannerKind
    gameId: string | null
    artId: string | null
    version: number
  }
  showcase: ProfileShowcaseGame[]
  stats: ProfileStats
}

export type ProfileImageTarget = 'avatar' | 'banner'

export const profileIpc = {
  get: () => invoke<ProfileView>('profile_get'),
  setName: (name: string | null) =>
    invoke<ProfileView>('profile_set_name', { name }),
  setBio: (bio: string | null) =>
    invoke<ProfileView>('profile_set_bio', { bio }),
  setAvatar: (kind: AvatarKind, gameId: string | null, color: AvatarColor) =>
    invoke<ProfileView>('profile_set_avatar', { kind, gameId, color }),
  setBanner: (kind: BannerKind, gameId: string | null) =>
    invoke<ProfileView>('profile_set_banner', { kind, gameId }),
  /** Opens Windows' Open dialog, checks the file and uses it; null when cancelled. */
  chooseImage: (target: ProfileImageTarget) =>
    invoke<ProfileView | null>('profile_choose_image', { target }),
  setShowcase: (gameIds: string[]) =>
    invoke<ProfileView>('profile_set_showcase', { gameIds }),
  reset: () => invoke<ProfileView>('profile_reset'),
  image: (target: ProfileImageTarget) =>
    invoke<ArrayBuffer>('profile_image', { target }),
}

/** The one letter in the round picture: the name's first letter, else the fallback's. */
export function profileInitial(name: string | null, fallback = 'S') {
  const letter = Array.from((name ?? '').trim())[0] ?? Array.from(fallback)[0]
  return (letter ?? 'S').toLocaleUpperCase()
}
