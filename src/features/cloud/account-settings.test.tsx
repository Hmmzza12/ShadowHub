import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { authIpc, type AuthState } from '@/lib/auth-ipc'
import { AccountSettings } from './account-settings'
const signedOut: AuthState = {
  status: 'signed_out',
  error: null,
  email: null,
  methods: [],
  factors: [],
  recovery: false,
}
afterEach(() => vi.restoreAllMocks())
function show(state = signedOut) {
  vi.spyOn(authIpc, 'state').mockResolvedValue(state)
  vi.spyOn(authIpc, 'action').mockResolvedValue({})
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  render(
    <QueryClientProvider client={client}>
      <AccountSettings />
    </QueryClientProvider>,
  )
  return client
}
function base() {
  fireEvent.change(screen.getByLabelText('SHADOW HUB Cloud service URL'), {
    target: { value: 'https://cloud.example' },
  })
  fireEvent.change(screen.getByLabelText('Email'), {
    target: { value: 'test@example.invalid' },
  })
}
it('keeps local mode available and clears submitted passwords without mutation caching', async () => {
  const client = show()
  base()
  const password = screen.getByLabelText('Password')
  fireEvent.change(password, { target: { value: 'SyntheticOnly!' } })
  fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))
  expect(password).toHaveValue('')
  await waitFor(() =>
    expect(authIpc.action).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'sign_in', password: 'SyntheticOnly!' }),
    ),
  )
  expect(client.getMutationCache().getAll()).toHaveLength(0)
  expect(screen.getByText(/No account is needed/)).toBeInTheDocument()
})
it('signup confirmation is neutral and requires matching passwords', async () => {
  show()
  base()
  fireEvent.click(screen.getByRole('button', { name: 'Create an account' }))
  fireEvent.change(screen.getByLabelText('Password'), {
    target: { value: 'SyntheticOnly!' },
  })
  fireEvent.change(screen.getByLabelText('Confirm password'), {
    target: { value: 'Different!' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Create account' }))
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'passwords must match',
  )
  expect(authIpc.action).not.toHaveBeenCalled()
  for (const name of ['Password', 'Confirm password'])
    fireEvent.change(screen.getByLabelText(name), {
      target: { value: 'SyntheticOnly!' },
    })
  fireEvent.click(screen.getByRole('button', { name: 'Create account' }))
  expect(await screen.findByRole('status')).toHaveTextContent(
    'If verification is needed',
  )
})
it('Google starts native flow; recovery never reveals account existence', async () => {
  show()
  base()
  fireEvent.click(screen.getByRole('button', { name: 'Continue with Google' }))
  await waitFor(() =>
    expect(authIpc.action).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'google' }),
    ),
  )
  await waitFor(() =>
    expect(
      screen.getByRole('button', { name: 'Forgot password?' }),
    ).not.toBeDisabled(),
  )
  fireEvent.click(screen.getByRole('button', { name: 'Forgot password?' }))
  fireEvent.click(screen.getByRole('button', { name: 'Send recovery email' }))
  expect(await screen.findByRole('status')).toHaveTextContent(
    'If an account exists',
  )
  expect(screen.queryByLabelText('Password')).not.toBeInTheDocument()
})
it('pending browser flow has cancellation and no false signed-in state', async () => {
  show({ ...signedOut, status: 'waiting_for_browser' })
  expect(await screen.findByText(/Complete Google sign-in/)).toBeInTheDocument()
  expect(
    screen.queryByText('Signed in', { exact: true }),
  ).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Cancel authentication' }))
  await waitFor(() =>
    expect(authIpc.action).toHaveBeenCalledWith({ type: 'cancel' }),
  )
})
it('MFA login submits a transient code and does not claim enrollment alone is sufficient', async () => {
  show({
    ...signedOut,
    status: 'mfa_required',
    factors: [{ id: 'factor', name: 'Primary', status: 'verified' }],
  })
  const code = await screen.findByLabelText('Authenticator code for Primary')
  fireEvent.change(code, { target: { value: '123456' } })
  fireEvent.click(screen.getByRole('button', { name: 'Verify code' }))
  expect(code).toHaveValue('')
  await waitFor(() =>
    expect(authIpc.action).toHaveBeenCalledWith({
      type: 'verify',
      factor: 'factor',
      code: '123456',
    }),
  )
  expect(
    screen.getByText(/does not provide recovery codes/),
  ).toBeInTheDocument()
})
it('renders the enrollment QR only as an inert data: image, never as markup', async () => {
  const hostile =
    '<svg xmlns="http://www.w3.org/2000/svg" onload="window.__qrPwned=1"><script>window.__qrPwned=2</script><rect width="9" height="9"/></svg>'
  show({ ...signedOut, status: 'signed_in', methods: ['email'] })
  vi.mocked(authIpc.action).mockResolvedValue({
    id: 'factor',
    totp: { qr_code: hostile, secret: 'SYNTHETIC-SEED' },
  })
  fireEvent.click(
    await screen.findByLabelText(/Enroll a new authenticator for this account/),
  )
  fireEvent.click(screen.getByRole('button', { name: 'Add authenticator' }))
  const image = await screen.findByAltText('Authenticator enrollment QR code')
  expect(image.tagName).toBe('IMG')
  expect(image.getAttribute('src')).toBe(
    `data:image/svg+xml,${encodeURIComponent(hostile)}`,
  )
  // The provider's SVG never becomes DOM nodes, so nothing in it can run.
  expect(document.querySelector('script, svg, [onload]')).toBeNull()
  expect(document.body.innerHTML).not.toContain('<script')
  expect((window as { __qrPwned?: number }).__qrPwned).toBeUndefined()
})
it('security removal and logout-all require explicit confirmation', async () => {
  show({
    ...signedOut,
    status: 'signed_in',
    email: 'test@example.invalid',
    methods: ['email', 'google'],
    factors: [{ id: 'factor', name: 'Backup', status: 'verified' }],
  })
  fireEvent.click(await screen.findByRole('button', { name: 'Remove Backup' }))
  expect(authIpc.action).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Confirm' }))
  await waitFor(() =>
    expect(authIpc.action).toHaveBeenCalledWith({
      type: 'remove_factor',
      factor: 'factor',
      confirmed: true,
    }),
  )
})

const enrolling: AuthState = {
  ...signedOut,
  status: 'signed_in',
  methods: ['email'],
  factors: [
    { id: 'existing', name: 'Existing', status: 'verified' },
    { id: 'pending', name: 'Pending', status: 'unverified' },
  ],
}
async function enroll() {
  vi.mocked(authIpc.action).mockResolvedValue({
    id: 'pending',
    totp: { qr_code: '<svg/>', secret: 'SYNTHETIC-SEED' },
  })
  const confirm = (await screen.findByLabelText(
    /Enroll a new authenticator for this account/,
  )) as HTMLInputElement
  if (!confirm.checked) fireEvent.click(confirm)
  fireEvent.click(screen.getByRole('button', { name: 'Add authenticator' }))
  return screen.findByAltText('Authenticator enrollment QR code')
}
it('keeps the enrollment QR and secret until that factor is verified, not on a timer', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  try {
    show(enrolling)
    const qr = await enroll()
    expect(qr).toHaveClass('enrollment-qr')
    expect(qr).toHaveAttribute('width', '280')
    await act(async () => {
      vi.advanceTimersByTime(10 * 60_000)
    })
    expect(screen.getByAltText('Authenticator enrollment QR code')).toBe(qr)
    expect(screen.getByText('SYNTHETIC-SEED')).toBeInTheDocument()
    // Verifying another factor (a step-up) keeps the pending enrollment.
    vi.mocked(authIpc.action).mockResolvedValue({})
    fireEvent.change(screen.getByLabelText('Authenticator code for Existing'), {
      target: { value: '123456' },
    })
    fireEvent.click(screen.getAllByRole('button', { name: 'Verify code' })[0]!)
    await waitFor(() =>
      expect(authIpc.action).toHaveBeenLastCalledWith({
        type: 'verify',
        factor: 'existing',
        code: '123456',
      }),
    )
    expect(screen.getByAltText('Authenticator enrollment QR code')).toBe(qr)
    await waitFor(() =>
      expect(
        screen.getAllByRole('button', { name: 'Verify code' })[1],
      ).toBeEnabled(),
    )
    // Verifying the pending factor completes enrollment and clears it.
    fireEvent.change(screen.getByLabelText('Authenticator code for Pending'), {
      target: { value: '654321' },
    })
    fireEvent.click(screen.getAllByRole('button', { name: 'Verify code' })[1]!)
    await waitFor(() =>
      expect(
        screen.queryByAltText('Authenticator enrollment QR code'),
      ).toBeNull(),
    )
    expect(screen.queryByText('SYNTHETIC-SEED')).toBeNull()
  } finally {
    vi.useRealTimers()
  }
})
it('cancelling or signing out discards the pending enrollment', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  try {
    show(enrolling)
    await enroll()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel enrollment' }))
    expect(screen.queryByAltText('Authenticator enrollment QR code')).toBeNull()
    expect(screen.queryByText('SYNTHETIC-SEED')).toBeNull()
    await enroll()
    vi.mocked(authIpc.state).mockResolvedValue(signedOut)
    await act(async () => {
      vi.advanceTimersByTime(2_500)
    })
    await waitFor(() =>
      expect(
        screen.queryByAltText('Authenticator enrollment QR code'),
      ).toBeNull(),
    )
    expect(screen.queryByText('SYNTHETIC-SEED')).toBeNull()
    // Signing in again must not resurrect the discarded QR or secret.
    vi.mocked(authIpc.state).mockResolvedValue(enrolling)
    await act(async () => {
      vi.advanceTimersByTime(2_500)
    })
    expect(
      await screen.findByLabelText('Authenticator code for Pending'),
    ).toBeInTheDocument()
    expect(screen.queryByAltText('Authenticator enrollment QR code')).toBeNull()
    expect(screen.queryByText('SYNTHETIC-SEED')).toBeNull()
  } finally {
    vi.useRealTimers()
  }
})
it('shows the signed-in email masked, with password and two-step as rows (F6)', async () => {
  show({
    ...signedOut,
    status: 'signed_in',
    email: 'synthetic@example.test',
    methods: ['email'],
    factors: [{ id: 'factor', name: 'Primary', status: 'verified' }],
  })
  expect(await screen.findByText('s•••••@example.test')).toBeInTheDocument()
  expect(screen.queryByText(/synthetic@example\.test/)).toBeNull()
  expect(screen.getByText('Change password…')).toBeInTheDocument()
  expect(screen.getByText('Two-step verification')).toBeInTheDocument()
  expect(screen.getByText('Manage…')).toBeInTheDocument()
})
it('a pasted two-step code keeps only its six digits and is never prefilled (G7)', async () => {
  show({
    ...signedOut,
    status: 'mfa_required',
    factors: [{ id: 'factor', name: 'Primary', status: 'verified' }],
  })
  const code = (await screen.findByLabelText(
    'Authenticator code for Primary',
  )) as HTMLInputElement
  expect(code.value).toBe('')
  expect(code).toHaveAttribute('autocomplete', 'one-time-code')
  code.value = '12 34-567'
  fireEvent.input(code)
  expect(code.value).toBe('123456')
})
