import { invoke } from '@tauri-apps/api/core'
import type { AchievementItem } from './achievement-ipc'

export interface Observation {
  id: string
  label: string
  reason: string
  format: 'json' | 'text' | 'log' | 'ini'
  profileSelector: string
  maxAgeSeconds: number
}
export interface LocalRule {
  id: string
  name: string
  description: string
  hidden: boolean
  icon: string
  version: number
  condition: {
    kind: string
    field?: { observation: string; selector: string }
    operator?: string
    value?: unknown
  }
  progress: {
    field: { observation: string; selector: string }
    target: number
  } | null
}
export interface LocalPack {
  id: string
  name: string
  version: number
  author: string
  apiVersion: number
  compatibleGames: { sourceInstanceId: string; externalId: string }[]
  observations: Observation[]
  rules: LocalRule[]
}
export interface Binding {
  id: string
  packId: string
  gameId: string
  profile: string
  enabled: boolean
  grantsJson: string
  generation: number
  status: string
  lastEvaluatedAt: number | null
  custom: boolean
}
export interface LocalAudit {
  id: string
  bindingId: string
  achievementId: string
  packVersion: number
  ruleVersion: number
  summary: string
  evidenceHash: string
  observedAt: number
}
export interface LocalView {
  gameTitles: Record<string, string>
  items: Record<string, AchievementItem[]>
  packs: { pack: LocalPack; removed: boolean }[]
  bindings: Binding[]
  audit: LocalAudit[]
}
export const localAchievementIpc = {
  explanation: (bindingId: string, achievementId: string) =>
    invoke<LocalAudit | null>('local_unlock_explanation', {
      bindingId,
      achievementId,
    }),
  view: (gameId: string | null) =>
    invoke<LocalView>('local_achievement_view', { gameId }),
  /** Windows' Open dialog for a .shadowpack file; null when cancelled. */
  pickPack: () => invoke<string | null>('pick_rule_pack'),
  install: (path: string, update: boolean) =>
    invoke<void>('local_pack_install', { path, update }),
  bind: (packId: string, gameId: string, profile: string) =>
    invoke<string>('local_pack_bind', { packId, gameId, profile }),
  configure: (
    bindingId: string,
    paths: Record<string, string>,
    enabled: boolean,
    confirmed: boolean,
  ) =>
    invoke<void>('local_file_configure', {
      bindingId,
      paths,
      enabled,
      confirmed,
    }),
  remove: (packId: string) =>
    invoke<void>('local_pack_remove', { packId, confirmed: true }),
  evaluate: (bindingId: string) =>
    invoke<void>('local_evaluate', { bindingId }),
  unlock: (bindingId: string, achievementId: string) =>
    invoke<void>('local_manual_unlock', {
      bindingId,
      achievementId,
      confirmed: true,
    }),
  custom: (
    gameId: string,
    name: string,
    description: string,
    icon: string,
    automatic:
      [Observation, LocalRule['condition'], LocalRule['progress']] | null,
  ) =>
    invoke<string>('local_custom_create', {
      gameId,
      name,
      description,
      icon,
      automatic,
    }),
}
