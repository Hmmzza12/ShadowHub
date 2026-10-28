import { describe, expect, it } from 'vitest'
import { authError } from './auth-ipc'
import { cloudError, pollUnlessSessionEnded, sessionEnded } from './cloud-ipc'

const generic =
  'Cloud operation could not complete. Refresh status, check the local test connection, and retry. Local backups remain available.'

describe('identity error messages', () => {
  const cases: [string, RegExp][] = [
    [
      'identity_unavailable',
      /could not verify your sign-in right now.*identity_unavailable/,
    ],
    [
      'identity_invalid',
      /could not be verified.*new sign-in.*identity_invalid/,
    ],
    ['identity_email_unverified', /not verified with the identity provider/],
    [
      'identity_environment_mismatch',
      /different SHADOW HUB environment.*identity_environment_mismatch/,
    ],
    [
      'cloud_request_invalid',
      /missing or invalid.*Sign in again.*cloud_request_invalid/,
    ],
    ['auth_device_name_invalid', /device name for this PC.*sign in again/],
    [
      'device_revoked',
      /PC was revoked.*local data is unchanged.*sign out in Cloud under Retention and account controls.*new device/,
    ],
    [
      'identity_account_mismatch',
      /different account.*local data is unchanged.*sign out in Cloud under Retention and account controls/,
    ],
    [
      'cloud_device_limit',
      /plan's number of PCs.*Revoke a PC.*upgrade to Cloud Plus.*Nothing was deleted/,
    ],
    [
      'identity_deletion_not_configured',
      /not configured secure provider-account deletion.*Nothing was deleted/,
    ],
    [
      'cloud_disconnect_before_switching_account',
      /different SHADOW HUB account.*sign out in Cloud under Retention and account controls first/,
    ],
  ]

  it.each(cases)(
    '%s has an actionable message in Cloud and Account views',
    (code, text) => {
      expect(cloudError(code)).toMatch(text)
      expect(authError(code)).toMatch(text)
      expect(cloudError(code)).not.toBe(generic)
    },
  )

  it('explains a revoked session for both global logout and a revoked PC', () => {
    const text = authError('identity_session_revoked')
    expect(text).toMatch(/Log out all devices/)
    expect(text).toMatch(/PC was revoked from another device/)
    expect(text).toMatch(
      /local data is unchanged.*Wait 30 seconds, then sign in again/,
    )
    expect(cloudError('identity_session_revoked')).toBe(
      'Authentication was revoked. Sign in again in Account.',
    )
  })

  it('keeps the generic fallback for unknown or non-string errors', () => {
    expect(cloudError('identity_something_new')).toBe(generic)
    expect(cloudError(new Error('raw provider text'))).toBe(generic)
    expect(authError(undefined)).toBe(generic)
  })
})

describe('authenticator enrollment messages', () => {
  it.each([
    ['auth_invalid_response', /could not accept.*auth_invalid_response/],
    ['auth_factor_name_conflict', /already exists.*different name/],
  ])('%s has its own message instead of the generic fallback', (code, text) => {
    expect(authError(code)).toMatch(text)
    expect(authError(code)).not.toBe(generic)
  })
})

describe('polling after the session ended', () => {
  it.each([
    'cloud_authentication_required',
    'identity_session_revoked',
    'auth_session_revoked',
    'device_revoked',
  ])('stops on %s', (code) => {
    expect(sessionEnded(code)).toBe(true)
    expect(pollUnlessSessionEnded(5000)({ state: { error: code } })).toBe(false)
  })
  it.each([null, 'cloud_offline_or_timeout', 'cloud_service_unavailable'])(
    'keeps polling on %s',
    (error) => {
      expect(sessionEnded(error)).toBe(false)
      expect(pollUnlessSessionEnded(5000)({ state: { error } })).toBe(5000)
    },
  )
})
