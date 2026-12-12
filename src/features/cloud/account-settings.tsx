import { useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { authIpc, authError, type AuthAction } from '@/lib/auth-ipc'
import { Button } from '@/components/feedback/button'
import {
  SettingRow,
  SettingsSection,
} from '@/features/settings/settings-controls'
import '@/features/settings/saves-pages.css'
import {
  REAUTHENTICATED_EVENT,
  SENSITIVE_SIGN_IN_ID,
  type CloudAccount,
} from '@/lib/cloud-ipc'

interface Enrollment {
  id: string
  totp: { qr_code: string; secret: string }
}
/** Settings › Account & security › sign-in and two-step (Batch F6). */
export function AccountSettings({
  account,
}: {
  account?: CloudAccount | null
}) {
  const client = useQueryClient()
  const state = useQuery({
    queryKey: ['auth'],
    queryFn: authIpc.state,
    retry: false,
    refetchInterval: 2000,
  })
  const [configuredEndpoint, setEndpoint] = useState(__CLOUD_ENDPOINT__)
  const endpoint = account?.endpoint ?? configuredEndpoint
  const [name, setName] = useState('My PC')
  const [email, setEmail] = useState('')
  const [mode, setMode] = useState<'sign_in' | 'sign_up' | 'recover'>('sign_in')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [enrollment, setEnrollment] = useState<Enrollment | null>(null)
  const [confirm, setConfirm] = useState<AuthAction | null>(null)
  const [showPassword, setShowPassword] = useState(false)
  const submitting = useRef(false)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const flow = [
    'waiting_for_browser',
    'verification_pending',
    'recovery_email_sent',
  ].includes(state.data?.status ?? '')
  const signedIn = ['signed_in', 'signed_in_cached', 'recovery_ready'].includes(
    state.data?.status ?? '',
  )
  // The pending enrollment (QR and manual secret) lives only in this component's
  // memory until it is verified or cancelled; signing out discards it too.
  const signedOut =
    state.data !== undefined &&
    !signedIn &&
    state.data.status !== 'mfa_required'
  if (signedOut && enrollment) setEnrollment(null)
  // A browser sign-in (Google) completes outside submit(): signal it when a
  // pending browser flow turns into a signed-in state.
  const previous = useRef(state.data?.status)
  useEffect(() => {
    const now = state.data?.status
    if (previous.current === 'waiting_for_browser' && signedIn)
      window.dispatchEvent(new Event(REAUTHENTICATED_EVENT))
    previous.current = now
  }, [state.data?.status, signedIn])
  const submit = async (action: AuthAction) => {
    if (submitting.current) return
    submitting.current = true
    setBusy(true)
    setError('')
    setNotice('')
    try {
      // Sensitive action parameters never enter a Query mutation cache.
      const result = await authIpc.action(action)
      if (mounted.current) {
        if (action.type === 'enroll')
          setEnrollment(result as unknown as Enrollment)
        if (['cancel', 'password', 'logout_all'].includes(action.type))
          setEnrollment(null)
        if (action.type === 'verify' || action.type === 'remove_factor') {
          const factor = action.factor
          setEnrollment((pending) => (pending?.id === factor ? null : pending))
        }
        if (action.type === 'sign_up' || action.type === 'resend')
          setNotice(
            'If verification is needed, check your email. Open the link on this PC while this flow is active.',
          )
        if (action.type === 'recover')
          setNotice(
            'If an account exists for this email, recovery instructions have been sent. Open the link on this PC.',
          )
        if (action.type === 'sign_in')
          window.dispatchEvent(new Event(REAUTHENTICATED_EVENT))
        if (action.type === 'password')
          setNotice(
            'Password updated. Sign in again. Your local library and backups are unchanged.',
          )
        setConfirm(null)
      }
      await Promise.all([
        client.invalidateQueries({ queryKey: ['auth'] }),
        client.invalidateQueries({ queryKey: ['cloud'] }),
      ])
    } catch (value) {
      if (mounted.current) setError(authError(value))
    } finally {
      submitting.current = false
      if (mounted.current) setBusy(false)
    }
  }
  const status = state.data?.status
  const verified = (state.data?.factors ?? []).filter(
    (f) => f.status === 'verified',
  ).length
  const google = state.data?.methods.includes('google')

  const signInForm = (
    <form
      className="sh-cloud-form"
      onSubmit={(event) => {
        event.preventDefault()
        const form = event.currentTarget
        const data = new FormData(form)
        const password = String(data.get('password') ?? '')
        const repeated = String(data.get('confirmPassword') ?? '')
        form
          .querySelectorAll<HTMLInputElement>(
            'input[type="password"],input[data-sensitive]',
          )
          .forEach((input) => {
            input.value = ''
          })
        if (mode === 'sign_up' && password !== repeated) {
          setError('The passwords must match. Please enter them again.')
          return
        }
        void submit(
          mode === 'recover'
            ? { type: 'recover', endpoint, device_name: name, email }
            : { type: mode, endpoint, device_name: name, email, password },
        )
      }}
    >
      <label className="sh-cloud-field">
        SHADOW HUB Cloud service URL
        <input
          className="sh-input"
          type="url"
          value={endpoint}
          onChange={(e) => setEndpoint(e.target.value)}
          placeholder="https://your-cloud-service.example"
          required
          disabled={busy || flow}
        />
      </label>
      <p className="sh-set-note">
        Use only the HTTPS service address supplied by the owner. Never enter a
        Supabase admin key here.
      </p>
      <label className="sh-cloud-field">
        PC display name
        <input
          className="sh-input"
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={80}
          required
          disabled={busy || flow}
        />
      </label>
      <span className="sh-set-buttons">
        <Button
          variant="primary"
          disabled={busy || flow || !endpoint || !name}
          onClick={() =>
            void submit({ type: 'google', endpoint, device_name: name })
          }
        >
          Continue with Google
        </Button>
      </span>
      <p className="sh-set-note">Or use email</p>
      <label className="sh-cloud-field">
        Email
        <input
          className="sh-input"
          name="email"
          type="email"
          autoComplete="username"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          required
          disabled={busy || flow}
        />
      </label>
      {mode !== 'recover' && (
        <label className="sh-cloud-field">
          Password
          <input
            className="sh-input"
            name="password"
            data-sensitive
            type={showPassword ? 'text' : 'password'}
            autoComplete={
              mode === 'sign_up' ? 'new-password' : 'current-password'
            }
            required
            maxLength={1024}
            disabled={busy || flow}
          />
        </label>
      )}
      {mode === 'sign_up' && (
        <label className="sh-cloud-field">
          Confirm password
          <input
            className="sh-input"
            name="confirmPassword"
            type="password"
            autoComplete="new-password"
            required
            maxLength={1024}
            disabled={busy || flow}
          />
        </label>
      )}
      {mode !== 'recover' && (
        <label className="sh-cloud-check">
          <input
            type="checkbox"
            checked={showPassword}
            onChange={(e) => setShowPassword(e.target.checked)}
          />
          Show password
        </label>
      )}
      <span className="sh-set-buttons">
        <Button variant="primary" type="submit" disabled={busy || flow}>
          {busy
            ? 'Please wait…'
            : mode === 'sign_up'
              ? 'Create account'
              : mode === 'recover'
                ? 'Send recovery email'
                : 'Sign in'}
        </Button>
        <Button
          variant="ghost"
          disabled={busy || flow}
          onClick={() => setMode(mode === 'sign_up' ? 'sign_in' : 'sign_up')}
        >
          {mode === 'sign_up' ? 'Back to sign in' : 'Create an account'}
        </Button>
        <Button
          variant="ghost"
          disabled={busy || flow}
          onClick={() => setMode(mode === 'recover' ? 'sign_in' : 'recover')}
        >
          {mode === 'recover' ? 'Back to sign in' : 'Forgot password?'}
        </Button>
      </span>
    </form>
  )

  // Authenticators: verify a code, remove one, or add another. Codes are asked
  // right here, only for the factor they belong to (F6).
  const factors = (
    <>
      <p className="sh-set-note">
        Add a backup authenticator so you can recover access if you lose your
        primary one. Supabase does not provide recovery codes here; losing every
        factor may require provider support.
      </p>
      {enrollment && (
        <div className="sh-cloud-key">
          <p className="sh-set-note">
            Scan this QR code and verify a generated code before enrollment is
            complete. It stays here until you verify a code or cancel; nothing
            on this screen is saved.
          </p>
          <img
            className="enrollment-qr"
            width={280}
            height={280}
            alt="Authenticator enrollment QR code"
            src={`data:image/svg+xml,${encodeURIComponent(enrollment.totp.qr_code)}`}
          />
          <details className="sh-set-more">
            <summary>Manual authenticator secret</summary>
            <code>{enrollment.totp.secret}</code>
          </details>
          <span className="sh-set-buttons">
            <Button variant="ghost" onClick={() => setEnrollment(null)}>
              Cancel enrollment
            </Button>
          </span>
        </div>
      )}
      {state.data?.factors.map((factor) => (
        <div className="sh-cloud-key" key={factor.id}>
          <span className="sh-dev__t">
            {factor.name}
            <span className="sh-set-chip">
              {factor.status === 'verified' ? 'On' : 'Not verified yet'}
            </span>
          </span>
          <form
            className="sh-cloud-unlock sh-set-buttons"
            onSubmit={(event) => {
              event.preventDefault()
              const form = event.currentTarget
              const code = String(new FormData(form).get('code') ?? '')
              form.reset()
              void submit({ type: 'verify', factor: factor.id, code })
            }}
          >
            <label className="sh-cloud-field">
              Authenticator code for {factor.name}
              <input
                className="sh-input sh-code-input"
                // G7: a pasted code with spaces or dashes keeps its six digits.
                onInput={(event) => {
                  const input = event.currentTarget
                  input.value = input.value.replace(/\D/g, '').slice(0, 6)
                }}
                name="code"
                autoComplete="one-time-code"
                inputMode="numeric"
                pattern="[0-9]{6}"
                maxLength={6}
                required
              />
            </label>
            <Button variant="primary" type="submit" disabled={busy}>
              Verify code
            </Button>
            {signedIn && (
              <Button
                variant="ghost"
                disabled={busy}
                onClick={() =>
                  setConfirm({
                    type: 'remove_factor',
                    factor: factor.id,
                    confirmed: true,
                  })
                }
              >
                Remove {factor.name}
              </Button>
            )}
          </form>
        </div>
      ))}
      {signedIn && (
        <form
          className="sh-cloud-form"
          onSubmit={(event) => {
            event.preventDefault()
            const data = new FormData(event.currentTarget)
            void submit({
              type: 'enroll',
              name: String(data.get('factorName')),
              confirmed: data.get('confirmEnroll') === 'on',
            })
          }}
        >
          <label className="sh-cloud-field">
            Authenticator name
            <input
              className="sh-input"
              name="factorName"
              defaultValue="Primary authenticator"
              maxLength={60}
              required
            />
          </label>
          <label className="sh-cloud-check">
            <input name="confirmEnroll" type="checkbox" required />
            Enroll a new authenticator for this account
          </label>
          <span className="sh-set-buttons">
            <Button variant="secondary" type="submit" disabled={busy}>
              Add authenticator
            </Button>
          </span>
        </form>
      )}
    </>
  )

  return (
    <>
      {state.isPending && (
        <p className="sh-set-note" role="status">
          Loading account state…
        </p>
      )}
      {(error || state.data?.error || state.error) && (
        <p className="sh-set-error" role="alert">
          {error || authError(state.data?.error ?? state.error)}
        </p>
      )}
      {notice && (
        <p className="sh-set-note" role="status">
          {notice}
        </p>
      )}
      {status === 'failed' && (
        <p className="sh-set-note">
          Start a new flow to retry; your local data is unchanged.
        </p>
      )}
      {!signedIn && (
        <p className="sh-set-note">
          No account is needed for your library, games, achievements, emulators
          or local save backups. Only online services need sign-in.
        </p>
      )}

      {signedIn && (
        <SettingsSection title="Sign-in">
          <SettingRow
            title="Email"
            description="Used to sign in and for receipts."
          >
            <span className="sh-glist__muted">
              {state.data?.email ? maskEmail(state.data.email) : 'Not loaded'}
            </span>
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() => void submit({ type: 'security' })}
            >
              Refresh account security
            </Button>
          </SettingRow>
          <SettingRow
            title="Sign-in methods"
            description={
              <>
                {state.data?.methods.join(', ') || 'Not loaded'}
                {!state.data?.manualLinking
                  ? ' · Manual linking is disabled for this provider configuration.'
                  : ''}
              </>
            }
          >
            <Button
              variant="secondary"
              disabled={busy || !state.data?.manualLinking}
              onClick={() =>
                setConfirm({
                  type: google ? 'unlink_google' : 'link_google',
                  confirmed: true,
                })
              }
            >
              {google ? 'Disconnect Google' : 'Link Google'}
            </Button>
          </SettingRow>
          <details className="sh-set-row sh-set-disclosure">
            <summary>
              <span className="sh-set-row__text">
                <span className="sh-set-row__title">Password</span>
                <span className="sh-set-row__desc">
                  {status === 'recovery_ready'
                    ? 'Reset your password now.'
                    : 'Add or change a Supabase password.'}
                </span>
              </span>
              <span className="sh-set-link">Change password…</span>
            </summary>
            <form
              className="sh-cloud-form"
              onSubmit={(event) => {
                event.preventDefault()
                const form = event.currentTarget
                const data = new FormData(form)
                const password = String(data.get('newPassword') ?? '')
                const repeated = String(data.get('repeatPassword') ?? '')
                const confirmed = data.get('confirmChange') === 'on'
                form.reset()
                if (password !== repeated) {
                  setError('The passwords must match. Please enter them again.')
                  return
                }
                void submit({ type: 'password', password, confirmed })
              }}
            >
              <label className="sh-cloud-field">
                New password
                <input
                  className="sh-input"
                  name="newPassword"
                  type="password"
                  autoComplete="new-password"
                  required
                  maxLength={1024}
                />
              </label>
              <label className="sh-cloud-field">
                Repeat new password
                <input
                  className="sh-input"
                  name="repeatPassword"
                  type="password"
                  autoComplete="new-password"
                  required
                  maxLength={1024}
                />
              </label>
              <label className="sh-cloud-check">
                <input name="confirmChange" type="checkbox" required />
                Change my password and revoke existing sessions. This does not
                change my Cloud encryption recovery key.
              </label>
              <span className="sh-set-buttons">
                <Button variant="primary" type="submit" disabled={busy}>
                  Save password
                </Button>
              </span>
            </form>
          </details>
          <details
            className="sh-set-row sh-set-disclosure"
            open={!!enrollment || undefined}
          >
            <summary>
              <span className="sh-set-row__text">
                <span className="sh-set-row__title">Two-step verification</span>
                <span className="sh-set-row__desc">
                  A code from your authenticator app at sign-in.
                </span>
              </span>
              <span className="sh-set-chip">{verified ? 'On' : 'Off'}</span>
              <span className="sh-set-link">Manage…</span>
            </summary>
            {factors}
          </details>
          <SettingRow
            title="If you forget your password"
            description="Use Forgot password? when signing in, from any device. Google-only accounts recover through Google; a Supabase reset cannot change a Google password."
          />
          <SettingRow
            title="Sessions"
            description="Sign in again before sensitive actions. If two-step verification is on, enter a fresh code. Refreshing a session alone is not reauthentication."
          >
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() =>
                setConfirm({ type: 'logout_all', confirmed: true })
              }
            >
              Log out all devices
            </Button>
          </SettingRow>
        </SettingsSection>
      )}

      {status === 'mfa_required' && (
        <SettingsSection title="Two-step verification">
          <div className="sh-set-row sh-set-row--stacked">{factors}</div>
        </SettingsSection>
      )}

      <details
        id={SENSITIVE_SIGN_IN_ID}
        className={signedIn ? 'sh-set-more' : 'sh-set-sec sh-account-signin'}
        open={!signedIn}
      >
        <summary>
          {signedIn
            ? 'Sign in again for a sensitive action'
            : 'Sign in or create an account'}
        </summary>
        {signInForm}
      </details>
      {flow && (
        <div className="sh-alert sh-alert--warning">
          <span role="status">
            {status === 'waiting_for_browser'
              ? 'Complete Google sign-in in your system browser.'
              : 'Check your email. This flow expires after ten minutes; keep this app open and use this PC.'}
          </span>
          <span className="sh-alert__actions">
            {status === 'verification_pending' && (
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() => void submit({ type: 'resend', email })}
              >
                Resend verification email
              </Button>
            )}
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() => void submit({ type: 'cancel' })}
            >
              Cancel authentication
            </Button>
          </span>
        </div>
      )}
      {!signedIn && (
        <p className="sh-set-note">
          Google-only account recovery happens through Google. Supabase password
          recovery cannot reset your Google password. Verified identity linking
          is handled by Supabase; manual linking is beta and must be enabled by
          the owner.
        </p>
      )}
      {confirm && (
        <div
          className="sh-alert sh-alert--warning"
          role="alertdialog"
          aria-label="Confirm security change"
        >
          <span>
            {confirm.type === 'link_google' || confirm.type === 'unlink_google'
              ? 'Change the Google identity linked to this account? Keep a verified working sign-in method before disconnecting Google.'
              : confirm.type === 'logout_all'
                ? 'Revoke all SHADOW HUB sessions and request global Supabase logout? Local data stays on each PC.'
                : 'Remove this authenticator? Make sure another usable sign-in and backup factor is available.'}
          </span>
          <span className="sh-alert__actions">
            <Button
              variant="ghost"
              data-safe-choice
              disabled={busy}
              onClick={() => setConfirm(null)}
            >
              Cancel
            </Button>
            <Button
              variant="primary"
              disabled={busy}
              onClick={() => void submit(confirm)}
            >
              Confirm
            </Button>
          </span>
        </div>
      )}
    </>
  )
}

/** "s•••••@gmail.com": enough to recognise the address, not to read it. */
function maskEmail(email: string) {
  const at = email.indexOf('@')
  if (at < 1) return '•••••'
  return `${email[0]}•••••${email.slice(at)}`
}
