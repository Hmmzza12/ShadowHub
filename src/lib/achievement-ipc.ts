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
  evidenceKind: 'official' | 'local' | 'user'
  userCorrected: boolean
  unlockedAt: number | null
  globalPercent: number | null
  progressCurrent: number | null
  progressTarget: number | null
  iconPath: string | null
  iconLockedPath: string | null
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
}
