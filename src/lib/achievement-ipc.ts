import { invoke } from '@tauri-apps/api/core'

export type AchievementState = 'unknown' | 'locked' | 'unlocked'

export interface AchievementProviderOption {
  id: string
  name: string
  kind: 'official' | 'local'
  availability:
    'available' | 'degraded' | 'requires_configuration' | 'unavailable'
  message: string
  cached: boolean
}

export interface AchievementSync {
  state: string
  completeness: string
  errorCode: string | null
  errorMessage: string | null
  lastAttemptAt: number | null
  lastSuccessAt: number | null
}

export interface AchievementItem {
  id: string
  name: string
  description: string | null
  hidden: boolean
  state: AchievementState
  /** Where the unlock comes from: a provider, a correction, or the person's own tick ("manual" on an
   * official list, "custom" for their own achievements). Ticked ones are never shown as official. */
  evidenceKind: 'official' | 'local' | 'user' | 'manual' | 'custom'
  userCorrected: boolean
  unlockedAt: number | null
  globalPercent: number | null
  progressCurrent: number | null
  progressTarget: number | null
  iconPath: string | null
  iconLockedPath: string | null
  /** A custom achievement's icon from the built-in set. */
  builtinIcon: string | null
  /** A trophy's grade, when its list has grades (RPCS3). */
  grade: 'platinum' | 'gold' | 'silver' | 'bronze' | null
  /** What it is worth, when its list has points. */
  points: number | null
  /** When it was unlocked in hardcore mode, when its list tells hardcore apart. */
  hardcoreUnlockedAt: number | null
  /** This row's tag when it differs from its list's (LOCAL: unlocked by a local achievement file). */
  badge: string | null
}

/** Ticks kept on a list the game doesn't show now ("You ticked 3 on the Steam list"). */
export interface OtherTicks {
  name: string
  count: number
  /** A list that shows them now, for "View that list"; null when none can. */
  providerId: string | null
}

/** One of the person's own achievements, as the editor shows it. */
export interface CustomAchievement {
  id: string
  name: string
  description: string | null
  hidden: boolean
  iconKind: 'none' | 'builtin' | 'file'
  iconRef: string | null
  position: number
  unlockedAt: number | null
}

export interface CustomAchievementInput {
  name: string
  description: string | null
  hidden: boolean
  iconKind: 'none' | 'builtin' | 'file'
  iconRef: string | null
}

/** "provider" a library game's own list; "synced" a Store match whose unlocks come from Steam;
 * "manual" an official list the person ticks; "custom" their own achievements; "none". */
export type AchievementMode =
  'provider' | 'synced' | 'manual' | 'custom' | 'none'

export interface UnlockNotice {
  gameId: string
  gameTitle: string
  items: {
    id: string
    name: string
    globalPercent: number | null
    iconPath: string | null
  }[]
}

export interface SteamLoginAccount {
  accountId: number
  name: string
  mostRecent: boolean
}

export interface SteamAchievementAccounts {
  accounts: SteamLoginAccount[]
  selected: number | null
  keyAccount: number | null
}

export interface AchievementDetails {
  gameId: string
  selectionMode: 'auto' | 'explicit'
  providerId: string | null
  providerName: string | null
  providerKind: 'official' | 'local' | null
  providers: AchievementProviderOption[]
  sync: AchievementSync | null
  total: number
  unlocked: number
  completionPercent: number | null
  items: AchievementItem[]
  message: string
  mode: AchievementMode
  steamAppId: number | null
  inSteamLibrary: boolean
  steamKey: boolean
  canTick: boolean
  customs: CustomAchievement[]
  /** The tag the list's rows carry (STEAM, RA, RPCS3); ticked rows say BY YOU. */
  providerBadge: string | null
  /** Rows can be corrected to locked or unlocked (a rule pack's list). */
  canCorrect: boolean
  otherTicks: OtherTicks[]
}

export const achievementIpc = {
  details: (gameId: string) =>
    invoke<AchievementDetails>('achievement_details', { gameId }),
  selectProvider: (gameId: string, providerId: string | null) =>
    invoke<AchievementDetails>('set_achievement_provider', {
      gameId,
      providerId,
    }),
  refresh: (gameId: string, providerId: string | null) =>
    invoke<AchievementDetails>('refresh_achievements', {
      gameId,
      providerId,
    }),
  cancel: (gameId: string, providerId: string) =>
    invoke<void>('cancel_achievement_refresh', { gameId, providerId }),
  correct: (
    gameId: string,
    providerId: string,
    achievementId: string,
    unlocked: boolean,
    reason: string,
  ) =>
    invoke<AchievementDetails>('correct_local_achievement', {
      gameId,
      providerId,
      achievementId,
      unlocked,
      reason,
      confirmed: true,
    }),
  icon: (relativePath: string) =>
    invoke<ArrayBuffer>('achievement_icon_bytes', { relativePath }),
  /** Unlocks found by the backend since the last call, each once. */
  takeUnlocks: () => invoke<UnlockNotice[]>('achievement_take_unlocks'),
  /** Ticks or unticks by hand (manual or custom mode); `at` in ms, null for now. */
  tick: (
    gameId: string,
    achievementId: string,
    unlocked: boolean,
    at: number | null = null,
  ) =>
    invoke<AchievementDetails>('achievement_tick', {
      gameId,
      achievementId,
      unlocked,
      at,
    }),
  createCustom: (gameId: string, input: CustomAchievementInput) =>
    invoke<AchievementDetails>('achievement_custom_create', { gameId, input }),
  updateCustom: (
    gameId: string,
    achievementId: string,
    input: CustomAchievementInput,
  ) =>
    invoke<AchievementDetails>('achievement_custom_update', {
      gameId,
      achievementId,
      input,
    }),
  deleteCustom: (gameId: string, achievementId: string) =>
    invoke<AchievementDetails>('achievement_custom_delete', {
      gameId,
      achievementId,
      confirmed: true,
    }),
  reorderCustom: (gameId: string, order: string[]) =>
    invoke<AchievementDetails>('achievement_custom_reorder', { gameId, order }),
  /** Keeps a picture file (picked with `pick_cover_image`) for a custom icon; returns its reference. */
  customIconFromFile: (path: string) =>
    invoke<string>('achievement_custom_icon_from_file', { path }),
  steamAccounts: () =>
    invoke<SteamAchievementAccounts>('achievement_steam_accounts'),
  setSteamAccount: (accountId: number | null) =>
    invoke<void>('set_achievement_steam_account', { accountId }),
}
