import { useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { authIpc, authError, type AuthAction } from '@/lib/auth-ipc'
import {
  REAUTHENTICATED_EVENT,
  SENSITIVE_SIGN_IN_ID,
  type CloudAccount,
} from '@/lib/cloud-ipc'

interface Enrollment {
  id: string
  totp: { qr_code: string; secret: string }
}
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
  const [configuredEndpoint, setEndpoint] = useState('')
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
  return (
    <section className="settings-panel" aria-labelledby="account-title">
      <div className="settings-panel-heading">
        <div>
          <p className="eyebrow">Optional online identity</p>
          <h2 id="account-title">SHADOW HUB Account</h2>
        </div>
        <span className="configuration-state">
          {signedIn
            ? 'Signed in'
            : status === 'mfa_required'
              ? 'Two-factor verification needed'
              : 'Local mode available'}
        </span>
      </div>
      <p>
        No account is needed for your library, games, achievements, emulators or
        local save backups. Only online services need sign-in.
      </p>
      {state.isPending && <p role="status">Loading account state…</p>}
      {(error || state.data?.error || state.error) && (
        <p role="alert">
          {error || authError(state.data?.error ?? state.error)}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      {status === 'failed' && (
        <p>Start a new flow to retry; your local data is unchanged.</p>
      )}
      {signedIn && (
        <div>
          <p>
            Verified email:{' '}
            {state.data?.email ?? 'Refresh security information to view email.'}
          </p>
          <p>
            Linked methods: {state.data?.methods.join(', ') || 'Not loaded'}
          </p>
          <button
            className="settings-button secondary"
            disabled={busy}
            onClick={() => void submit({ type: 'security' })}
          >
            Refresh account security
          </button>
        </div>
      )}
      <details id={SENSITIVE_SIGN_IN_ID} open={!signedIn}>
        <summary>
          {signedIn
            ? 'Sign in again for a sensitive action'
            : 'Sign in or create an account'}
        </summary>
        <form
          className="settings-form"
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
          <label>
            SHADOW HUB Cloud service URL
            <input
              type="url"
              value={endpoint}
              onChange={(e) => setEndpoint(e.target.value)}
              placeholder="https://your-cloud-service.example"
              required
              disabled={busy || flow}
            />
          </label>
          <p className="field-help">
            Use only the HTTPS service address supplied by the owner. Never
            enter a Supabase admin key here.
          </p>
          <label>
            PC display name
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={80}
              required
              disabled={busy || flow}
            />
          </label>
          <button
            type="button"
            className="settings-button"
            disabled={busy || flow || !endpoint || !name}
            onClick={() =>
              void submit({ type: 'google', endpoint, device_name: name })
            }
          >
            Continue with Google
          </button>
          <p>Or use email</p>
          <label>
            Email
            <input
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
            <label>
              Password
              <input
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
            <label>
              Confirm password
              <input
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
            <label>
              <input
                type="checkbox"
                checked={showPassword}
                onChange={(e) => setShowPassword(e.target.checked)}
              />
              Show password
            </label>
          )}
          <button className="settings-button" disabled={busy || flow}>
            {busy
              ? 'Please wait…'
              : mode === 'sign_up'
                ? 'Create account'
                : mode === 'recover'
                  ? 'Send recovery email'
                  : 'Sign in'}
          </button>
          <div className="settings-actions">
            <button
              type="button"
              className="settings-button secondary"
              disabled={busy || flow}
              onClick={() =>
                setMode(mode === 'sign_up' ? 'sign_in' : 'sign_up')
              }
            >
              {mode === 'sign_up' ? 'Back to sign in' : 'Create an account'}
            </button>
            <button
              type="button"
              className="settings-button secondary"
              disabled={busy || flow}
              onClick={() =>
                setMode(mode === 'recover' ? 'sign_in' : 'recover')
              }
            >
              {mode === 'recover' ? 'Back to sign in' : 'Forgot password?'}
            </button>
          </div>
        </form>
      </details>
      {flow && (
        <div>
          <p role="status">
            {status === 'waiting_for_browser'
              ? 'Complete Google sign-in in your system browser.'
              : 'Check your email. This flow expires after ten minutes; keep this app open and use this PC.'}
          </p>
          {status === 'verification_pending' && (
            <button
              className="settings-button secondary"
              disabled={busy}
              onClick={() => void submit({ type: 'resend', email })}
            >
              Resend verification email
            </button>
          )}
          <button
            className="settings-button secondary"
            disabled={busy}
            onClick={() => void submit({ type: 'cancel' })}
          >
            Cancel authentication
          </button>
        </div>
      )}
      <p className="field-help">
        Google-only account recovery happens through Google. Supabase password
        recovery cannot reset your Google password. Verified identity linking is
        handled by Supabase; manual linking is beta and must be enabled by the
        owner.
      </p>
      {(signedIn || status === 'mfa_required') && (
        <>
          <h3>Security</h3>
          {signedIn && (
            <div>
              <button
                className="settings-button secondary"
                disabled={busy || !state.data?.manualLinking}
                onClick={() =>
                  setConfirm({
                    type: state.data?.methods.includes('google')
                      ? 'unlink_google'
                      : 'link_google',
                    confirmed: true,
                  })
                }
              >
                {state.data?.methods.includes('google')
                  ? 'Disconnect Google'
                  : 'Link Google'}
              </button>
              {!state.data?.manualLinking && (
                <p>
                  Manual linking is disabled for this provider configuration.
                </p>
              )}
            </div>
          )}
          <p>
            Sign in again before sensitive actions. If two-factor authentication
            is enabled, enter a fresh code. Refreshing a session alone is not
            reauthentication.
          </p>
          {signedIn && (
            <form
              className="settings-form"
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
              <h4>
                {status === 'recovery_ready'
                  ? 'Reset your password'
                  : 'Add or change a Supabase password'}
              </h4>
              <label>
                New password
                <input
                  name="newPassword"
                  type="password"
                  autoComplete="new-password"
                  required
                  maxLength={1024}
                />
              </label>
              <label>
                Repeat new password
                <input
                  name="repeatPassword"
                  type="password"
                  autoComplete="new-password"
                  required
                  maxLength={1024}
                />
              </label>
              <label>
                <input name="confirmChange" type="checkbox" required />
                Change my password and revoke existing sessions. This does not
                change my Cloud encryption recovery key.
              </label>
              <button className="settings-button" disabled={busy}>
                Save password
              </button>
            </form>
          )}
          <h4>Two-factor authentication</h4>
          <p>
            Add a backup authenticator so you can recover access if you lose
            your primary one. Supabase does not provide recovery codes here;
            losing every factor may require provider support.
          </p>
          {enrollment && (
            <div>
              <p>
                Scan this QR code and verify a generated code before enrollment
                is complete. It stays here until you verify a code or cancel;
                nothing on this screen is saved.
              </p>
              <img
                className="enrollment-qr"
                width={280}
                height={280}
                alt="Authenticator enrollment QR code"
                src={`data:image/svg+xml,${encodeURIComponent(enrollment.totp.qr_code)}`}
              />
              <details>
                <summary>Manual authenticator secret</summary>
                <code>{enrollment.totp.secret}</code>
              </details>
              <button
                className="settings-button secondary"
                onClick={() => setEnrollment(null)}
              >
                Cancel enrollment
              </button>
            </div>
          )}
          {state.data?.factors.map((factor) => (
            <div key={factor.id}>
              <p>
                {factor.name} — {factor.status}
              </p>
              <form
                className="settings-form"
                onSubmit={(event) => {
                  event.preventDefault()
                  const form = event.currentTarget
                  const code = String(new FormData(form).get('code') ?? '')
                  form.reset()
                  void submit({ type: 'verify', factor: factor.id, code })
                }}
              >
                <label>
                  Authenticator code for {factor.name}
                  <input
                    name="code"
                    autoComplete="one-time-code"
                    inputMode="numeric"
                    pattern="[0-9]{6}"
                    maxLength={6}
                    required
                  />
                </label>
                <button className="settings-button" disabled={busy}>
                  Verify code
                </button>
              </form>
              {signedIn && (
                <button
                  className="settings-button secondary"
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
                </button>
              )}
            </div>
          ))}
          {signedIn && (
            <form
              className="settings-form"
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
              <label>
                Authenticator name
                <input
                  name="factorName"
                  defaultValue="Primary authenticator"
                  maxLength={60}
                  required
                />
              </label>
              <label>
                <input name="confirmEnroll" type="checkbox" required />
                Enroll a new authenticator for this account
              </label>
              <button className="settings-button secondary" disabled={busy}>
                Add authenticator
              </button>
            </form>
          )}
          {signedIn && (
            <button
              className="settings-button secondary"
              disabled={busy}
              onClick={() =>
                setConfirm({ type: 'logout_all', confirmed: true })
              }
            >
              Log out all devices
            </button>
          )}
        </>
      )}
      {confirm && (
        <fieldset className="settings-form">
          <legend>Confirm security change</legend>
          <p>
            {confirm.type === 'link_google' || confirm.type === 'unlink_google'
              ? 'Change the Google identity linked to this account? Keep a verified working sign-in method before disconnecting Google.'
              : confirm.type === 'logout_all'
                ? 'Revoke all SHADOW HUB sessions and request global Supabase logout? Local data stays on each PC.'
                : 'Remove this authenticator? Make sure another usable sign-in and backup factor is available.'}
          </p>
          <button
            className="settings-button"
            disabled={busy}
            onClick={() => void submit(confirm)}
          >
            Confirm
          </button>
          <button
            className="settings-button secondary"
            disabled={busy}
            onClick={() => setConfirm(null)}
          >
            Cancel
          </button>
        </fieldset>
      )}
    </section>
  )
}
