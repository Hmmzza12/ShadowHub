import { invoke } from '@tauri-apps/api/core'
import type { RestoreBatch, RestorePreviewItem } from './save-ipc'
import { billingError } from './billing-ipc'
export interface CloudAccount {
  endpoint: string
  accountId: string
  deviceId: string
  recoveryConfirmed: boolean
}
export interface CloudBinding {
  profileId: string
  remoteProfileId: string
  rootMapJson: string
  enabled: boolean
  baselineLocalId: string | null
  baselineRemoteId: string | null
  remoteHead: string | null
  lastSync: number | null
  state: string
  errorCode: string | null
}
export interface CloudView {
  account: CloudAccount | null
  bindings: CloudBinding[]
  busy: boolean
  productionReady: boolean
  localHeads: Record<string, string | null>
}
export interface CloudStatus {
  access_state: 'active' | 'grace' | 'inactive'
  status: string
  entitlement: string
  period_end: number
  grace_days: number
  used_bytes: number
  quota_bytes: number
  keep_versions: number
  level?: 'free_account' | 'cloud' | 'plus'
  tier?: 'free_account' | 'cloud' | 'plus'
  device_limit?: number
  history_days?: number
  history_protect_before?: number
  devices_in_use?: number
  download_only?: boolean
  // A plan an administrator granted to this account; it ends on `grant_ends_at`.
  granted?: boolean
  grant_ends_at?: number | null
}
export interface CloudDevice {
  id: string
  name: string
  platform: string
  created_at: number
  last_seen: number
  revoked: number
}
export interface CloudSnapshot {
  id: string
  device_id: string
  parent_id: string | null
  manifest_object: string
  content_id: string
  captured_at: number
  created_at: number
  preserved: number
  state: string
}
export interface CloudHistory {
  head: string | null
  snapshots: CloudSnapshot[]
  next: string | null
  head_snapshot: CloudSnapshot | null
}
export interface CloudManifest {
  id: string
  profileId: string
  createdAt: number
  files: { rootId: string; path: string; size: number; hash: string }[]
}
export type CloudAction =
  | {
      type: 'import_version'
      profile: string
      snapshot: string
      confirmed: boolean
    }
  | {
      type: 'sign_in'
      endpoint: string
      fixture: string
      device_name: string
      confirmed: boolean
    }
  | {
      type: 'sign_out' | 'fixture_entitlement' | 'delete_account'
      confirmed: boolean
    }
  | { type: 'confirm_recovery'; saved: boolean }
  | {
      type: 'bind_profile'
      profile: string
      remote: string | null
      mapping: Record<string, string>
      enabled: boolean
      confirmed: boolean
    }
  | { type: 'toggle'; profile: string; enabled: boolean }
  | {
      type: 'enqueue'
      profile: string
      action: 'sync' | 'keep_local' | 'use_cloud' | 'keep_both'
      confirmed: boolean
      review_local: string | null
      review_remote: string | null
    }
  | { type: 'discard'; profile: string; confirmed: boolean }
  | { type: 'cancel' }
  | { type: 'revoke_device'; device: string; confirmed: boolean }
  | { type: 'trim_history'; confirmed: boolean }
export interface LibrarySyncStatus {
  enabled: boolean
  firstSyncDone: boolean
  pendingReview: boolean
  lastSync: number | null
  undoUntil: number | null
  errorCode: string | null
}
export interface LibrarySummary {
  gamesChanged: number
  favorites: number
  hidden: number
  // Games shown again (no longer hidden) on this PC (F32).
  shown: number
  statuses: number
  editedFields: number
  settings: number
  sessions: number
  artwork: number
  matches: number
  notOnThisPc: number
  localGames: number
}
export type LibrarySettingsChoice = 'keep_local' | 'use_cloud'
export interface LibraryRemoteGame {
  key: string
  name: string | null
  favorite: boolean
  status: string | null
}
export interface LibraryConfirm {
  settings?: LibrarySettingsChoice
  accept: boolean
}
export type LibraryOutcome =
  | {
      state: 'synced'
      summary: LibrarySummary
      uploaded: boolean
      downloadOnly: boolean
    }
  | {
      state: 'review'
      summary: LibrarySummary
      firstSync: boolean
      settingsDiffer: boolean
    }
// Restore points (Plus): pinned Cloud versions with labels sealed on the PC.
export interface CloudPin {
  snapshotId: string
  profileId: string | null
  gameTitle: string | null
  label: string | null
  capturedAt: number
  pinnedAt: number
  thisPc: boolean
}
export interface CloudPins {
  pins: CloudPin[]
  readOnly: boolean
}
export interface CloudRestorePreview {
  items: RestorePreviewItem[]
  notOnThisPc: number
}
export const cloudIpc = {
  view: () => invoke<CloudView>('cloud_view'),
  status: () => invoke<CloudStatus>('cloud_status'),
  devices: () => invoke<CloudDevice[]>('cloud_devices'),
  profiles: () =>
    invoke<{ id: string; head: string | null }[]>('cloud_profiles'),
  history: (profileId: string, before: string | null = null) =>
    invoke<CloudHistory>('cloud_history', { profileId, before }),
  inspect: (profileId: string) =>
    invoke<{ manifest: CloudManifest; roots: string[] }>('cloud_inspect', {
      profileId,
    }),
  setupRecovery: () => invoke<string>('cloud_setup_recovery'),
  unlock: (recovery: string) => invoke<void>('cloud_unlock', { recovery }),
  action: (action: CloudAction) => invoke<void>('cloud_action', { action }),
  libraryStatus: () => invoke<LibrarySyncStatus>('cloud_library_status'),
  libraryEnable: (enabled: boolean) =>
    invoke<void>('cloud_library_enable', { enabled }),
  librarySync: (confirm: LibraryConfirm | null = null) =>
    invoke<LibraryOutcome>('cloud_library_sync', { confirm }),
  libraryUndo: () => invoke<LibrarySummary>('cloud_library_undo'),
  libraryRemoteGames: () =>
    invoke<LibraryRemoteGame[]>('cloud_library_remote_games'),
  pins: () => invoke<CloudPins>('cloud_pins'),
  pinCreate: (profile: string, label: string, snapshot: string | null = null) =>
    invoke<string>('cloud_pin_create', { profile, snapshot, label }),
  pinRename: (snapshot: string, label: string) =>
    invoke<void>('cloud_pin_rename', { snapshot, label }),
  pinDelete: (snapshot: string) =>
    invoke<void>('cloud_pin_delete', { snapshot, confirmed: true }),
  pinRestore: (snapshot: string) =>
    invoke<string>('cloud_pin_restore', { snapshot, confirmed: true }),
  /** G8 "Save as a file…": Windows' Save dialog for a .txt with the key's 24 words. */
  saveKeyFile: (words: string[]) =>
    invoke<boolean>('save_recovery_key_file', { words }),
  /** `latest`: every save's newest Cloud version (Cloud and Plus); else Plus history at `at`. */
  restoreAtPreview: (at: number, latest = false) =>
    invoke<CloudRestorePreview>('cloud_restore_at_preview', { at, latest }),
  restoreAt: (at: number, latest = false) =>
    invoke<RestoreBatch>('cloud_restore_at', { at, latest, confirmed: true }),
}
// A sensitive Cloud action (recovery key, device revoke, data deletion) needs a
// sign-in from the last 5 minutes. When it is refused for that, the Cloud view
// shows why next to the action and finishes it after the Account view signals a
// successful sign-in with this event.
export const REAUTHENTICATED_EVENT = 'shadow-hub:reauthenticated'
export const SENSITIVE_SIGN_IN_ID = 'sensitive-sign-in'
export function needsReauthentication(error: unknown): boolean {
  return (
    error === 'identity_reauthentication_required' ||
    error === 'auth_reauthentication_required'
  )
}
// Codes that mean this PC's Cloud session has ended (revoked, expired or logged
// out everywhere). Polling stops on them until the user signs in again, when the
// queries are refreshed and polling resumes.
const SESSION_ENDED = [
  'cloud_authentication_required',
  'identity_session_revoked',
  'auth_session_revoked',
  'device_revoked',
]
export function sessionEnded(error: unknown): boolean {
  return typeof error === 'string' && SESSION_ENDED.includes(error)
}
export function pollUnlessSessionEnded(ms: number) {
  return (query: { state: { error: unknown } }) =>
    sessionEnded(query.state.error) ? false : ms
}
export function cloudError(error: unknown): string {
  const code = typeof error === 'string' ? error : ''
  if (
    [
      'identity_reauthentication_required',
      'auth_reauthentication_required',
    ].includes(code)
  )
    return 'Sign in again in Account before this sensitive action, and verify a fresh authenticator code if MFA is enabled.'
  if (code === 'auth_offline_or_timeout')
    return 'Offline or timed out. Local features remain available; retry account access shortly.'
  if (code === 'auth_session_revoked' || code === 'identity_session_revoked')
    return 'Authentication was revoked. Sign in again in Account.'
  if (code === 'auth_logout_remote_unconfirmed')
    return 'Signed out locally. Remote logout was not confirmed; revoke this PC from another signed-in device or wait for the session to expire.'
  if (code.startsWith('billing_')) return billingError(code)
  const messages: Record<string, string> = {
    // Delete Cloud account data also deletes the provider identity; without the
    // server-side deletion key nothing is deleted.
    identity_deletion_not_configured:
      'The owner has not configured secure provider-account deletion. Nothing was deleted.',
    cloud_offline_or_timeout:
      'Cloud is offline or timed out. Local saves remain available; queued transfers retry with backoff.',
    cloud_authentication_required:
      'Your session expired or this device was revoked. Sign in again; a revoked device needs a new identity.',
    identity_unavailable:
      'The SHADOW HUB service could not verify your sign-in right now. Your local library and backups are unaffected. Try again in a minute; if it keeps happening, tell the service owner the code identity_unavailable.',
    identity_invalid:
      'Your sign-in could not be verified. Start a new sign-in from this window; if it keeps happening, tell the service owner the code identity_invalid.',
    identity_email_unverified:
      'Your email address is not verified with the identity provider yet. Verify it, then sign in again.',
    identity_environment_mismatch:
      'This service URL belongs to a different SHADOW HUB environment than your account. Check the service URL, or tell the service owner the code identity_environment_mismatch.',
    cloud_request_invalid:
      'The SHADOW HUB service refused this request because a required detail was missing or invalid. Your local data is unchanged. Sign in again from Account; if it keeps happening, tell the service owner the code cloud_request_invalid.',
    auth_device_name_invalid:
      'Enter a device name for this PC (1 to 80 characters, not only spaces, no line breaks), then sign in again.',
    device_revoked:
      'This PC was revoked from another device and can no longer use the Cloud. Your local data is unchanged. To use the Cloud again, sign out in Cloud under Retention and account controls, then sign in; this PC is registered as a new device.',
    identity_account_mismatch:
      'This sign-in belongs to a different account than the one this PC is connected to. Your local data is unchanged. Sign in with the connected account, or sign out in Cloud under Retention and account controls before switching accounts.',
    cloud_disconnect_before_switching_account:
      'This PC is connected to a different SHADOW HUB account. Your local data is unchanged. To switch accounts, sign out in Cloud under Retention and account controls first, then sign in.',
    cloud_library_disabled: 'Library sync is off on this PC.',
    cloud_library_key_required:
      'Enter your recovery key on this PC to sync your library and settings.',
    cloud_library_newer_version:
      'Another PC uses a newer SHADOW HUB library format. Update SHADOW HUB on this PC to keep syncing; nothing was changed here.',
    cloud_library_invalid:
      'The Cloud copy of your library could not be read. Nothing changed on this PC. Try again; if it keeps happening, tell the service owner the code cloud_library_invalid.',
    cloud_library_too_large:
      'Your library data is larger than SHADOW HUB can sync (16 MiB). Nothing was changed.',
    cloud_library_conflict_retry:
      'Another PC was syncing at the same time. Try again in a moment.',
    cloud_library_undo_expired:
      'Undo is no longer available: it lasts 7 days after a sync.',
    cloud_library_unavailable:
      'Library sync is not set up in the Cloud yet. It starts with your next sync while your plan is active.',
    cloud_library_local_read_failed:
      "SHADOW HUB could not read this PC's library for sync. Nothing was changed. Try again; if it keeps happening, export diagnostics.",
    cloud_library_apply_failed:
      "SHADOW HUB could not update this PC's library from your other PCs. Nothing was changed. Try again.",
    cloud_rate_limited:
      'Too many sync requests in a short time. SHADOW HUB will try again in a few minutes.',
    cloud_entitlement_inactive:
      'Cloud uploads are not enabled. During grace you can still explicitly recover a cloud version. Local backup remains free.',
    cloud_quota_or_entitlement:
      'Cloud quota or entitlement prevents upload. Your local snapshot is unchanged.',
    cloud_device_limit:
      "Cloud sync is limited to your plan's number of PCs. Revoke a PC you no longer use under Devices, or upgrade to Cloud Plus. Nothing was deleted, and local backups on this PC are unchanged.",
    cloud_conflict:
      'Both histories changed. Review the two versions and choose what to keep.',
    cloud_conflict_review_required:
      'The reviewed version changed. Refresh history and review again before restoring.',
    cloud_recovery_confirmation_required:
      'Save your recovery key and confirm before enabling Cloud transfers.',
    cloud_use_existing_recovery_key:
      'Cloud encryption is already initialized. Enter the existing recovery key on this PC.',
    cloud_authentication_failed:
      'The recovery key or encrypted data could not be authenticated. Check the key; no live save was changed.',
    cloud_busy:
      'A Cloud operation is running. Wait for it to finish or cancel the transfer.',
    cloud_cache_limit_review_required:
      'Cloud staging reached its 4 GiB safety limit. Cancel and discard paused transfers before retrying.',
    cloud_stale_transfer_review_required:
      'This prepared transfer no longer matches current history. Discard it, then compare again.',
    cloud_cancelled:
      'Transfer cancelled. Local history is unchanged. Sync Now can resume it.',
    save_operation_busy:
      'A local save operation is busy. Try again after it finishes.',
    cloud_pin_limit:
      'You have reached the restore point limit: 10 per game and 200 in total. Delete one you no longer need, then try again.',
    cloud_pin_plus_only:
      'Creating and renaming restore points is part of Cloud Plus. Your existing restore points stay available to restore or delete.',
    cloud_pin_over_quota:
      'Your Cloud storage is full, so no new restore points can be created. Existing ones are kept. Delete old versions or restore points to free space.',
    cloud_pin_unavailable:
      'That restore point no longer exists. Refresh the list.',
    cloud_pin_label_invalid:
      'Give the restore point a name of 1 to 80 characters, without line breaks.',
    cloud_pin_upload_pending:
      'The new version is still uploading. Pin it from the Cloud history when the upload finishes.',
    cloud_pin_upload_failed:
      'The new version could not be uploaded, so no restore point was created. Check Cloud Saves for this game.',
    cloud_pin_nothing_to_pin:
      'There is no backup of this game yet. Back it up first.',
    cloud_pin_not_on_this_pc:
      'This restore point belongs to a game that is not set up on this PC.',
    cloud_restore_plus_only:
      'Restoring from Cloud history is part of Cloud Plus. You can still restore the whole PC from the history on this PC.',
    cloud_restore_plan_outside_window:
      "Pick a date within your plan's Cloud history.",
  }
  return (
    messages[code] ??
    'Cloud operation could not complete. Refresh status and try again. Local backups remain available.'
  )
}
