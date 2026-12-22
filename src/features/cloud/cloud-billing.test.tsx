import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  cleanup,
} from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { CloudBilling, RECONCILE_POLL_MS } from './cloud-billing'
import {
  billingIpc as ipc,
  billingError,
  historyText,
  limitsText,
  money,
  planName,
  type BillingStatus,
} from '@/lib/billing-ipc'
const free: BillingStatus = {
  configured: true,
  environment: 'sandbox',
  plan: 'free',
  status: 'free',
}
function show(status = free) {
  vi.spyOn(ipc, 'status').mockResolvedValue(status)
  vi.spyOn(ipc, 'plans').mockResolvedValue({
    plans: [
      ['cloud_monthly', '299', 'month', 5, 2, 30],
      ['cloud_yearly', '2940', 'year', 5, 2, 30],
      ['plus_monthly', '499', 'month', 50, 5, 365],
      ['plus_yearly', '4788', 'year', 50, 5, 365],
    ].map(([plan, amount, interval, gib, deviceLimit, historyDays]) => ({
      plan: plan as 'cloud_monthly',
      tier: String(plan).startsWith('plus')
        ? ('plus' as const)
        : ('cloud' as const),
      amount: String(amount),
      currency: 'EUR',
      interval: String(interval),
      quotaBytes: Number(gib) * 1024 ** 3,
      deviceLimit: Number(deviceLimit),
      historyDays: Number(historyDays),
    })),
  })
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  render(
    <QueryClientProvider client={client}>
      <CloudBilling />
    </QueryClientProvider>,
  )
  return client
}
/** Waits for the plan cards and picks the billing interval. */
async function plans(interval: 'monthly' | 'yearly') {
  fireEvent.click(
    await screen.findByRole('radio', {
      name: interval === 'yearly' ? /^Yearly/ : 'Monthly',
    }),
  )
  await screen.findAllByRole('listitem')
}
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})
it('keeps unconfigured billing explicit and offers no invented prices', async () => {
  show({ ...free, configured: false })
  expect(
    await screen.findByText(/Billing is not configured/),
  ).toBeInTheDocument()
  expect(ipc.plans).not.toHaveBeenCalled()
  expect(
    screen.queryByRole('button', { name: /^Choose / }),
  ).not.toBeInTheDocument()
  expect(
    screen.getByText(/Local backups are free; only Cloud is paid/),
  ).toBeInTheDocument()
})
it('fetches prices on request and confirms before opening checkout without granting entitlement', async () => {
  const action = vi.spyOn(ipc, 'action').mockResolvedValue({ opened: true })
  const client = show()
  await plans('monthly')
  fireEvent.click(
    await screen.findByRole('button', { name: 'Choose Cloud monthly' }),
  )
  expect(action).not.toHaveBeenCalled()
  expect(
    screen.getByText(/tax included \(5 GB · 2 PCs · 30-day history\)/),
  ).toBeInTheDocument()
  expect(screen.getByText(/Review the final price/)).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Keep unchanged' }))
  expect(action).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Choose Cloud monthly' }))
  fireEvent.click(
    screen.getByRole('button', { name: 'Confirm billing action' }),
  )
  await waitFor(() =>
    expect(action).toHaveBeenCalledWith({
      action: 'checkout',
      plan: 'cloud_monthly',
      confirmed: true,
    }),
  )
  expect(
    await screen.findByText(/Opening checkout is not proof of payment/),
  ).toBeInTheDocument()
  expect(client.getQueryData(['cloud', 'billing'])).toEqual(free)
  expect(
    screen.getByRole('button', { name: 'Choose Cloud monthly' }),
  ).toBeDisabled()
})
it('fails visibly when provider prices are unavailable', async () => {
  show()
  vi.mocked(ipc.plans).mockRejectedValue('cloud_service_unavailable')
  await plans('monthly')
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Prices are unavailable',
  )
  expect(
    screen.queryByRole('button', { name: 'Choose Cloud monthly' }),
  ).not.toBeInTheDocument()
})
it('requires a provider preview followed by confirmation for a plan switch', async () => {
  // D7: monthly to yearly is charged now; the provider's amount is shown.
  const action = vi.spyOn(ipc, 'action').mockResolvedValue({
    plan: 'cloud_yearly',
    charge: 'now',
    amount: '2700',
    credit: '0',
    currency: 'EUR',
    version: '2026-10-03T12:00:00Z',
    billingDate: null,
  })
  show({
    ...free,
    plan: 'cloud_monthly',
    tier: 'cloud',
    status: 'active',
    subscriptionReference: 'sub_fixture',
  })
  await plans('yearly')
  fireEvent.click(
    await screen.findByRole('button', {
      name: 'Switch to Cloud yearly',
    }),
  )
  const text = await screen.findByText(
    /Charged now: .*27\.00\. Your year starts today\./,
  )
  // F24: no credit from Paddle, so none is mentioned.
  expect(text).not.toHaveTextContent(/unused time|minus/i)
  expect(text).toHaveTextContent('Your limits stay the same.')
  expect(text).toHaveTextContent('If that payment fails, nothing changes.')
  expect(action).toHaveBeenCalledTimes(1)
  fireEvent.click(
    screen.getByRole('button', { name: 'Confirm billing action' }),
  )
  await waitFor(() =>
    expect(action).toHaveBeenCalledWith({
      action: 'switch',
      plan: 'cloud_yearly',
      version: '2026-10-03T12:00:00Z',
      confirmed: true,
    }),
  )
})
it('yearly to monthly names the charge and the unused time Paddle credits', async () => {
  const action = vi.spyOn(ipc, 'action').mockResolvedValue({
    plan: 'cloud_monthly',
    charge: 'now',
    amount: '0',
    credit: '2450',
    currency: 'EUR',
    version: '2026-10-03T12:00:00Z',
    billingDate: null,
  })
  show({
    ...free,
    plan: 'cloud_yearly',
    tier: 'cloud',
    status: 'active',
    subscriptionReference: 'sub_fixture',
  })
  await plans('monthly')
  fireEvent.click(
    await screen.findByRole('button', {
      name: 'Switch to Cloud monthly',
    }),
  )
  const text = await screen.findByText(
    /Charged now: .*0\.00\. Unused time \(.*24\.50\) is credited to your Paddle balance\./,
  )
  expect(text).toHaveTextContent('Your limits stay the same.')
  fireEvent.click(
    screen.getByRole('button', { name: 'Confirm billing action' }),
  )
  await waitFor(() =>
    expect(action).toHaveBeenCalledWith({
      action: 'switch',
      plan: 'cloud_monthly',
      version: '2026-10-03T12:00:00Z',
      confirmed: true,
    }),
  )
})
it('monthly to yearly names a credit only when Paddle reports one (F24)', async () => {
  vi.spyOn(ipc, 'action').mockResolvedValue({
    plan: 'cloud_yearly',
    charge: 'now',
    amount: '2940',
    credit: '180',
    currency: 'EUR',
    version: '2026-10-03T12:00:00Z',
    billingDate: null,
  })
  show({
    ...free,
    plan: 'cloud_monthly',
    tier: 'cloud',
    status: 'active',
    subscriptionReference: 'sub_fixture',
  })
  await plans('yearly')
  fireEvent.click(
    await screen.findByRole('button', {
      name: 'Switch to Cloud yearly',
    }),
  )
  expect(
    await screen.findByText(
      /Charged now: .*29\.40\. Unused time \(.*1\.80\) is credited to your Paddle balance\. Your year starts today\./,
    ),
  ).toBeInTheDocument()
})
it('Plus monthly to Cloud yearly is charged now and keeps the never-delete downgrade text', async () => {
  vi.spyOn(ipc, 'action').mockResolvedValue({
    plan: 'cloud_yearly',
    charge: 'now',
    amount: '2210',
    credit: '0',
    currency: 'EUR',
    version: '2026-10-03T12:00:00Z',
    billingDate: null,
  })
  show({
    ...free,
    plan: 'plus_monthly',
    tier: 'plus',
    status: 'active',
    subscriptionReference: 'sub_fixture',
  })
  await plans('yearly')
  fireEvent.click(
    await screen.findByRole('button', {
      name: 'Switch to Cloud yearly',
    }),
  )
  const text = await screen.findByText(/Charged now: .*22\.10/)
  expect(text).toHaveTextContent('Your year starts today.')
  expect(text).toHaveTextContent('Your new limits apply now.')
  expect(text).toHaveTextContent('Nothing in your Cloud is deleted')
  expect(text).toHaveTextContent('older history stays available to restore')
  expect(text).not.toHaveTextContent('Your limits stay the same.')
})
it('cancel renewal and management links need confirmation; no local feature is gated', async () => {
  const action = vi.spyOn(ipc, 'action').mockResolvedValue({ accepted: true })
  show({
    ...free,
    plan: 'cloud_monthly',
    tier: 'cloud',
    status: 'active',
    subscriptionReference: 'sub_fixture',
  })
  fireEvent.click(await screen.findByRole('button', { name: 'Cancel Cloud…' }))
  expect(action).not.toHaveBeenCalled()
  expect(
    screen.getByText(/followed by download-only grace/),
  ).toBeInTheDocument()
  fireEvent.click(
    screen.getByRole('button', { name: 'Confirm billing action' }),
  )
  await waitFor(() =>
    expect(action).toHaveBeenCalledWith({ action: 'cancel', confirmed: true }),
  )
  fireEvent.click(screen.getByRole('button', { name: 'Open Paddle portal ↗' }))
  expect(action).toHaveBeenCalledTimes(1)
  expect(
    screen.getByText(/No payment details are collected/),
  ).toBeInTheDocument()
})
it('uncertain checkout warns against another charge', async () => {
  vi.spyOn(ipc, 'action').mockRejectedValue('billing_checkout_uncertain')
  show()
  await plans('yearly')
  fireEvent.click(
    await screen.findByRole('button', { name: 'Choose Cloud yearly' }),
  )
  fireEvent.click(
    screen.getByRole('button', { name: 'Confirm billing action' }),
  )
  expect(await screen.findByRole('alert')).toHaveTextContent('Do not pay again')
})
it('a rejected checkout says nothing was charged and allows a retry', async () => {
  const action = vi
    .spyOn(ipc, 'action')
    .mockRejectedValue('billing_checkout_rejected')
  show()
  await plans('monthly')
  fireEvent.click(
    await screen.findByRole('button', { name: 'Choose Cloud monthly' }),
  )
  fireEvent.click(
    screen.getByRole('button', { name: 'Confirm billing action' }),
  )
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'nothing was charged',
  )
  expect(action).toHaveBeenCalledTimes(1)
})
it('sandbox status says test payments only, not that no subscription exists', async () => {
  show({
    configured: true,
    environment: 'sandbox',
    plan: 'cloud_monthly',
    status: 'active',
  })
  expect(
    await screen.findByText(/SANDBOX \/ TEST — test payments only/),
  ).toBeInTheDocument()
  expect(screen.getByText(/^Status: active/)).toBeInTheDocument()
  // The board's TEST PAYMENTS label sits next to the interval switch (F5).
  expect(screen.getByText('TEST PAYMENTS')).toBeInTheDocument()
  expect(screen.queryByText(/no live subscription/)).not.toBeInTheDocument()
})
it('activation polling stops after four reconciliations and never repeats checkout', async () => {
  const action = vi.spyOn(ipc, 'action').mockResolvedValue({ opened: true })
  show()
  await plans('monthly')
  fireEvent.click(
    await screen.findByRole('button', { name: 'Choose Cloud monthly' }),
  )
  vi.useFakeTimers()
  await act(async () => {
    fireEvent.click(
      screen.getByRole('button', { name: 'Confirm billing action' }),
    )
    await vi.advanceTimersByTimeAsync(10)
  })
  await act(async () => {
    await vi.advanceTimersByTimeAsync(RECONCILE_POLL_MS * 4 + 2000)
  })
  expect(
    action.mock.calls.filter(([op]) => op.action === 'reconcile'),
  ).toHaveLength(4)
  expect(
    action.mock.calls.filter(([op]) => op.action === 'checkout'),
  ).toHaveLength(1)
  await act(async () => {
    await vi.advanceTimersByTimeAsync(120000)
  })
  expect(
    action.mock.calls.filter(([op]) => op.action === 'reconcile'),
  ).toHaveLength(4)
  expect(
    screen.getByText(/Automatic activation checks ended/),
  ).toBeInTheDocument()
})
it('activation polls stay outside the 30 s throttle and a throttled poll is not counted', async () => {
  expect(RECONCILE_POLL_MS).toBeGreaterThan(30000)
  let throttledOnce = false
  const action = vi.spyOn(ipc, 'action').mockImplementation(async (op) => {
    if (op.action === 'reconcile' && !throttledOnce) {
      throttledOnce = true
      throw 'billing_reconcile_throttled'
    }
    return { opened: true }
  })
  show()
  await plans('monthly')
  fireEvent.click(
    await screen.findByRole('button', { name: 'Choose Cloud monthly' }),
  )
  vi.useFakeTimers()
  await act(async () => {
    fireEvent.click(
      screen.getByRole('button', { name: 'Confirm billing action' }),
    )
    await vi.advanceTimersByTimeAsync(10)
  })
  const reconciles = () =>
    action.mock.calls.filter(([op]) => op.action === 'reconcile').length
  await act(async () => {
    await vi.advanceTimersByTimeAsync(30500)
  })
  expect(reconciles()).toBe(0)
  await act(async () => {
    await vi.advanceTimersByTimeAsync(RECONCILE_POLL_MS * 4)
  })
  // The throttled first poll is not counted, and the stop timer still ends
  // polling after four intervals: four calls in total, no error shown.
  expect(reconciles()).toBe(4)
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  expect(
    action.mock.calls.filter(([op]) => op.action === 'checkout'),
  ).toHaveLength(1)
})
it('a declined plan change says nothing changed and nothing was charged', () => {
  expect(billingError('billing_change_rejected')).toMatch(
    /nothing changed and nothing was charged/,
  )
  expect(billingError('billing_change_rejected')).not.toBe(
    billingError('some_unknown_code'),
  )
})
it('formats provider minor units including zero-decimal currencies', () => {
  expect(money('400', 'USD')).toContain('4.00')
  expect(money('400', 'JPY')).toContain('400')
  expect(() => money('invalid', 'USD')).toThrow()
})
it('shows each tier for the chosen interval with tax-included prices and limits', async () => {
  show()
  await plans('monthly')
  await screen.findAllByRole('button', { name: /^Choose / })
  const subscribe = () =>
    screen
      .getAllByRole('button', { name: /^Choose / })
      .map((b) => b.getAttribute('aria-label'))
  expect(subscribe()).toEqual([
    'Choose Cloud monthly',
    'Choose Cloud Plus monthly',
  ])
  expect(
    screen.getByText(/^Yearly: Cloud .*29\.40, Cloud Plus .*47\.88/),
  ).toBeInTheDocument()
  expect(
    screen.getByRole('radio', { name: /^Yearly · save up to 20%/ }),
  ).toBeInTheDocument()
  await plans('yearly')
  expect(subscribe()).toEqual([
    'Choose Cloud yearly',
    'Choose Cloud Plus yearly',
  ])
  expect(screen.getByText('50 GB · 1-year history')).toBeInTheDocument()
  expect(screen.getByText('Up to 5 PCs')).toBeInTheDocument()
  expect(screen.getAllByText('/ year, tax included')).toHaveLength(2)
  expect(
    screen.queryByRole('button', { name: 'Upgrade to Cloud Plus' }),
  ).toBeNull()
})
it('upgrade to Cloud Plus previews the charge now and needs confirmation', async () => {
  const action = vi.spyOn(ipc, 'action').mockResolvedValue({
    plan: 'plus_yearly',
    charge: 'now',
    amount: '1848',
    currency: 'EUR',
    version: '2026-10-25T12:00:00Z',
    billingDate: null,
  })
  show({
    ...free,
    plan: 'cloud_yearly',
    tier: 'cloud',
    level: 'cloud',
    status: 'active',
    subscriptionReference: 'sub_fixture',
  })
  fireEvent.click(
    await screen.findByRole('button', { name: 'Upgrade to Cloud Plus' }),
  )
  expect(
    await screen.findByText(
      /Paddle charges .* now .* If that payment fails, nothing changes\./,
    ),
  ).toBeInTheDocument()
  expect(action).toHaveBeenCalledWith({
    action: 'preview',
    plan: 'plus_yearly',
  })
  fireEvent.click(
    screen.getByRole('button', { name: 'Confirm billing action' }),
  )
  await waitFor(() =>
    expect(action).toHaveBeenLastCalledWith({
      action: 'switch',
      plan: 'plus_yearly',
      version: '2026-10-25T12:00:00Z',
      confirmed: true,
    }),
  )
})
it('an upgrade covered by the credit balance says the difference is settled on the next bill', async () => {
  vi.spyOn(ipc, 'action').mockResolvedValue({
    plan: 'plus_monthly',
    charge: 'next_billing_period',
    creditCovers: true,
    amount: '499',
    currency: 'EUR',
    version: '2026-10-25T12:00:00Z',
    billingDate: '2026-11-25T00:00:00Z',
  })
  show({
    ...free,
    plan: 'cloud_monthly',
    tier: 'cloud',
    level: 'cloud',
    status: 'active',
    subscriptionReference: 'sub_fixture',
  })
  fireEvent.click(
    await screen.findByRole('button', { name: 'Upgrade to Cloud Plus' }),
  )
  expect(
    await screen.findByText(
      'Upgrade to Cloud Plus monthly? Your credit balance covers this upgrade. Any difference is settled on your next bill.',
    ),
  ).toBeInTheDocument()
  expect(screen.queryByText(/Paddle charges/)).toBeNull()
})
it('a downgrade preview says nothing is deleted and uploads pause above the limits', async () => {
  vi.spyOn(ipc, 'action').mockResolvedValue({
    plan: 'cloud_monthly',
    charge: 'next_billing_period',
    amount: '299',
    currency: 'EUR',
    version: '2026-10-25T12:00:00Z',
    billingDate: '2026-11-25T00:00:00Z',
  })
  show({
    ...free,
    plan: 'plus_monthly',
    tier: 'plus',
    level: 'plus',
    status: 'active',
    subscriptionReference: 'sub_fixture',
  })
  expect(
    screen.queryByRole('button', { name: 'Upgrade to Cloud Plus' }),
  ).toBeNull()
  await plans('monthly')
  fireEvent.click(
    await screen.findByRole('button', {
      name: 'Switch to Cloud monthly',
    }),
  )
  expect(
    await screen.findByText(
      /Nothing in your Cloud is deleted: .* uploads pause .* older history stays available to restore\./,
    ),
  ).toBeInTheDocument()
})
it('names plans and limits plainly', () => {
  expect(planName('plus_yearly')).toBe('Cloud Plus yearly')
  expect(planName('cloud_monthly')).toBe('Cloud monthly')
  expect(planName('free')).toBe('Free account')
  expect(historyText(30)).toBe('30-day history')
  expect(historyText(365)).toBe('1-year history')
  expect(
    limitsText({
      quotaBytes: 5 * 1024 ** 3,
      deviceLimit: 2,
      historyDays: 30,
    }),
  ).toBe('5 GB · 2 PCs · 30-day history')
})
it('signed out, the plans say where to sign in instead of a billing error', async () => {
  vi.spyOn(ipc, 'status').mockRejectedValue('cloud_not_connected')
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <CloudBilling />
    </QueryClientProvider>,
  )
  expect(
    await screen.findByText(/Sign in under Account & security/),
  ).toBeInTheDocument()
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.getByRole('list', { name: 'Plans' })).toBeInTheDocument()
})
