import { invoke } from '@tauri-apps/api/core'

export type ExtensionPermission =
  | 'source_observations'
  | 'metadata_patches'
  | 'achievement_evidence'
  | 'selected_game'
  | 'storage'
  | 'events'
  | 'context_actions'
export interface ExtensionManifest {
  id: string
  name: string
  version: string
  author: string
  description: string
  apiVersion: number
  runtime: string
  capabilities: string[]
  permissions: ExtensionPermission[]
  configuration: Record<string, string>
}
export interface ExtensionView {
  id: string
  manifest: ExtensionManifest | null
  enabled: boolean
  grants: ExtensionPermission[]
  settings: Record<string, string>
  generation: number
  status: string
  errorCode: string | null
}
export const extensionIpc = {
  actions: (gameId: string) =>
    invoke<
      Array<{
        extensionId: string
        actionId: string
        label: string
        provider: string
      }>
    >('extension_game_actions', { gameId }),
  action: (gameId: string, extensionId: string, actionId: string) =>
    invoke<string>('extension_game_action', { gameId, extensionId, actionId }),
  list: () => invoke<ExtensionView[]>('extension_list'),
  /** Windows' Open dialog for a .shadowext file; null when cancelled. */
  pickPackage: () => invoke<string | null>('pick_extension_package'),
  install: (path: string, replaceId: string | null) =>
    invoke<void>('extension_install', { path, replaceId }),
  configure: (
    id: string,
    grants: ExtensionPermission[],
    settings: Record<string, string>,
    enabled: boolean,
    confirmed: boolean,
  ) =>
    invoke<void>('extension_configure', {
      id,
      grants,
      settings,
      enabled,
      confirmed,
    }),
  remove: (id: string) =>
    invoke<void>('extension_remove', { id, confirmed: true }),
  cancel: (id: string) => invoke<void>('extension_cancel', { id }),
}
