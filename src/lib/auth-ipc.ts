import { invoke } from '@tauri-apps/api/core'
import { cloudError } from './cloud-ipc'
export interface AuthState {
  manualLinking?: boolean
  status: string
  error: string | null
  email: string | null
  methods: string[]
  factors: { id: string; name: string; status: string }[]
  recovery: boolean
}
export type AuthAction =
  | { type: 'link_google' | 'unlink_google'; confirmed: boolean }
  | {
      type: 'sign_in' | 'sign_up'
      endpoint: string
      device_name: string
      email: string
      password: string
    }
  | { type: 'google'; endpoint: string; device_name: string }
  | { type: 'recover'; endpoint: string; device_name: string; email: string }
  | { type: 'resend'; email: string }
  | { type: 'cancel' | 'security' }
  | { type: 'enroll'; name: string; confirmed: boolean }
  | { type: 'verify'; factor: string; code: string }
  | { type: 'remove_factor'; factor: string; confirmed: boolean }
  | { type: 'password'; password: string; confirmed: boolean }
  | { type: 'logout_all'; confirmed: boolean }
export const authIpc = {
  state: () => invoke<AuthState>('auth_state'),
  action: (action: AuthAction) =>
    invoke<Record<string, unknown>>('auth_action', { action }),
}
export function authError(error: unknown): string {
  const code = typeof error === 'string' ? error : ''
  const messages: Record<string, string> = {
    auth_password_changed_revocation_pending:
      'Your password changed, but session revocation could not be confirmed. Keep this window open and retry Sign out all PCs when the service is available.',
    auth_password_changed_provider_logout_pending:
      'Your password changed and SHADOW HUB sessions were revoked. Provider logout could not be confirmed. Wait 30 seconds, sign in again, and retry Sign out all PCs.',
    auth_linking_disabled:
      'Manual identity linking is a provider beta capability. The owner has not enabled it for this project.',
    auth_last_method:
      'Add a verified email/password sign-in method before disconnecting Google. Your final usable method cannot be removed.',
    auth_offline_or_timeout:
      'Offline or timed out. Local features still work. Your saved credentials have not been removed; retry shortly.',
    auth_provider_unavailable:
      'The identity service is temporarily unavailable. Try again later.',
    auth_request_rejected:
      'Authentication could not be completed. Check your details or use account recovery.',
    auth_email_unverified:
      'Verify your email before signing in. Check your inbox or request another verification email.',
    auth_password_rules:
      'The provider rejected this password. Choose a stronger password that meets your account policy.',
    auth_session_revoked:
      'Your authentication session has expired or was revoked. Sign in again.',
    identity_session_revoked:
      'This session was revoked, either by Sign out all PCs or because this PC was revoked from another device. Your local data is unchanged. Wait 30 seconds, then sign in again.',
    identity_reauthentication_required:
      'Sign in again just before this action. If two-factor authentication is enabled, verify a fresh authenticator code.',
    auth_reauthentication_required:
      'Sign in again to confirm this security action.',
    identity_mfa_required:
      'Verify a code from one of your authenticators to finish signing in.',
    auth_invalid_response:
      'The identity service sent a response SHADOW HUB could not accept. Try again; if it keeps happening, tell the service owner the code auth_invalid_response.',
    auth_factor_name_conflict:
      'An authenticator with this name already exists on your account. Choose a different name and try again.',
    auth_code_invalid:
      'That authenticator code was not accepted. Check the clock and try a fresh code.',
    auth_rate_limited: 'Too many attempts. Wait before trying again.',
    identity_rate_limited: 'Too many attempts. Wait before trying again.',
    auth_callback_invalid:
      'The browser callback was rejected. Cancel and start authentication again from this window.',
    auth_callback_timeout:
      'The authentication link timed out. Start a new flow and open the email/browser on this PC.',
    auth_flow_in_progress:
      'Finish or cancel the current browser/email flow first.',
    auth_cancelled: 'Authentication cancelled.',
    auth_sign_in_required: 'Sign in to view account security.',
    identity_deletion_not_configured:
      'The owner has not configured secure provider-account deletion. Nothing was deleted.',
    auth_logout_remote_unconfirmed:
      'Signed out on this PC. Remote logout could not be confirmed; remote sessions may remain valid until expiry. Use another signed-in device to revoke this PC.',
    auth_configuration_invalid:
      'The identity configuration does not match the approved Supabase project. Contact the service owner.',
  }
  return messages[code] ?? cloudError(error)
}

/** "s•••••@gmail.com": enough to recognise the address, not to read it. */
export function maskEmail(email: string) {
  const at = email.indexOf('@')
  if (at < 1) return '•••••'
  return `${email[0]}•••••${email.slice(at)}`
}
