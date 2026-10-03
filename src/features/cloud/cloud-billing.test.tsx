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
import { CloudBilling } from './cloud-billing'
import { billingIpc as ipc, money, type BillingStatus } from '@/lib/billing-ipc'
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
      { plan: 'monthly', amount: '400', currency: 'USD', interval: 'month' },
      { plan: 'yearly', amount: '4000', currency: 'USD', interval: 'year' },
    ],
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
    screen.queryByRole('button', { name: /Subscribe/ }),
  ).not.toBeInTheDocument()
  expect(screen.getByText(/LOCAL BACKUPS — FREE/)).toBeInTheDocument()
})
it('fetches prices on request and confirms before opening checkout without granting entitlement', async () => {
  const action = vi.spyOn(ipc, 'action').mockResolvedValue({ opened: true })
  const client = show()
  fireEvent.click(
    await screen.findByRole('button', { name: 'View monthly / yearly plans' }),
  )
  fireEvent.click(
    await screen.findByRole('button', { name: 'Subscribe monthly' }),
  )
  expect(action).not.toHaveBeenCalled()
  expect(screen.getByText(/Review the final price, tax/)).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Keep unchanged' }))
  expect(action).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Subscribe monthly' }))
  fireEvent.click(
    screen.getByRole('button', { name: 'Confirm billing action' }),
  )
  await waitFor(() =>
    expect(action).toHaveBeenCalledWith({
      action: 'checkout',
      plan: 'monthly',
      confirmed: true,
    }),
  )
  expect(
    await screen.findByText(/Opening checkout is not proof of payment/),
  ).toBeInTheDocument()
  expect(client.getQueryData(['cloud', 'billing'])).toEqual(free)
  expect(
    screen.getByRole('button', { name: 'Subscribe monthly' }),
  ).toBeDisabled()
})
it('fails visibly when provider prices are unavailable', async () => {
  show()
  vi.mocked(ipc.plans).mockRejectedValue('cloud_service_unavailable')
  fireEvent.click(
    await screen.findByRole('button', { name: 'View monthly / yearly plans' }),
  )
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Prices are unavailable',
  )
  expect(
    screen.queryByRole('button', { name: 'Subscribe monthly' }),
  ).not.toBeInTheDocument()
})
it('requires a provider preview followed by confirmation for a plan switch', async () => {
  const action = vi.spyOn(ipc, 'action').mockResolvedValue({
    plan: 'yearly',
    amount: '3200',
    currency: 'USD',
    version: '2026-10-03T12:00:00Z',
    billingDate: null,
  })
  show({
    ...free,
    plan: 'monthly',
    status: 'active',
    subscriptionReference: 'sub_fixture',
  })
  fireEvent.click(
    await screen.findByRole('button', { name: 'View monthly / yearly plans' }),
  )
  fireEvent.click(
    await screen.findByRole('button', { name: 'Preview yearly switch' }),
  )
  expect(
    await screen.findByText(/Paddle estimates the next transaction/),
  ).toBeInTheDocument()
  expect(action).toHaveBeenCalledTimes(1)
  fireEvent.click(
    screen.getByRole('button', { name: 'Confirm billing action' }),
  )
  await waitFor(() =>
    expect(action).toHaveBeenCalledWith({
      action: 'switch',
      plan: 'yearly',
      version: '2026-10-03T12:00:00Z',
      confirmed: true,
    }),
  )
})
it('cancel renewal and management links need confirmation; no local feature is gated', async () => {
  const action = vi.spyOn(ipc, 'action').mockResolvedValue({ accepted: true })
  show({
    ...free,
    plan: 'monthly',
    status: 'active',
    subscriptionReference: 'sub_fixture',
  })
  fireEvent.click(await screen.findByRole('button', { name: 'Cancel renewal' }))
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
  fireEvent.click(screen.getByRole('button', { name: 'Manage subscription' }))
  expect(action).toHaveBeenCalledTimes(1)
  expect(
    screen.getByText(/No payment details are collected/),
  ).toBeInTheDocument()
})
it('uncertain checkout warns against another charge', async () => {
  vi.spyOn(ipc, 'action').mockRejectedValue('billing_checkout_uncertain')
  show()
  fireEvent.click(
    await screen.findByRole('button', { name: 'View monthly / yearly plans' }),
  )
  fireEvent.click(
    await screen.findByRole('button', { name: 'Subscribe yearly' }),
  )
  fireEvent.click(
    screen.getByRole('button', { name: 'Confirm billing action' }),
  )
  expect(await screen.findByRole('alert')).toHaveTextContent('Do not pay again')
})
it('activation polling stops after four reconciliations and never repeats checkout', async () => {
  const action = vi.spyOn(ipc, 'action').mockResolvedValue({ opened: true })
  show()
  fireEvent.click(
    await screen.findByRole('button', { name: 'View monthly / yearly plans' }),
  )
  fireEvent.click(
    await screen.findByRole('button', { name: 'Subscribe monthly' }),
  )
  vi.useFakeTimers()
  await act(async () => {
    fireEvent.click(
      screen.getByRole('button', { name: 'Confirm billing action' }),
    )
    await vi.advanceTimersByTimeAsync(10)
  })
  await act(async () => {
    await vi.advanceTimersByTimeAsync(122000)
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
it('formats provider minor units including zero-decimal currencies', () => {
  expect(money('400', 'USD')).toContain('4.00')
  expect(money('400', 'JPY')).toContain('400')
  expect(() => money('invalid', 'USD')).toThrow()
})
