import { invoke } from '@tauri-apps/api/core'

export interface NewVersion {
  version: string
  /** One short line from the version file: always shown as plain text. */
  text: string
}

export interface VersionNoticeSettings {
  /** False while this build has no address to look at. */
  available: boolean
  enabled: boolean
}

export type VersionChecked =
  { state: 'newest' } | { state: 'failed' } | ({ state: 'newer' } & NewVersion)

export const VERSION_NOTICE_KEY = ['version-notice'] as const
export const VERSION_SETTINGS_KEY = ['version-notice', 'settings'] as const

/** "New version available". The addresses are in src-tauri/src/application/version_notice.rs. */
export const versionIpc = {
  settings: () => invoke<VersionNoticeSettings>('version_notice_settings'),
  setEnabled: (on: boolean) =>
    invoke<VersionNoticeSettings>('set_version_notice', { on }),
  /** The newer version to tell about, or null. Looks at most once a day. */
  notice: () => invoke<NewVersion | null>('version_notice'),
  checkNow: () => invoke<VersionChecked>('version_check_now'),
  notNow: (version: string) => invoke<void>('version_not_now', { version }),
  open: (page: 'download' | 'whatsNew') =>
    invoke<void>('open_version_page', { page }),
}
