import { describe, expect, it } from 'vitest'
import { authError } from './auth-ipc'
import { cloudError } from './cloud-ipc'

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
  ]

  it.each(cases)(
    '%s has an actionable message in Cloud and Account views',
    (code, text) => {
      expect(cloudError(code)).toMatch(text)
      expect(authError(code)).toMatch(text)
      expect(cloudError(code)).not.toBe(generic)
    },
  )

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
