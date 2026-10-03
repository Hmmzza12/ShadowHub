import { invoke } from '@tauri-apps/api/core'
export type Plan = 'monthly' | 'yearly'
export interface BillingStatus {
  configured: boolean
  environment: 'sandbox' | 'live' | null
  plan: string
  status: string
  periodEnd?: number | null
  cancelAtEnd?: boolean
  subscriptionReference?: string | null
  lastUpdated?: number | null
  pendingCheckout?: string | null
}
export interface Price {
  plan: Plan
  amount: string
  currency: string
  interval: string
}
export interface Preview {
  plan: Plan
  amount: string
  currency: string
  version: string
  billingDate: string | null
}
export interface BillingOperation {
  action:
    | 'checkout'
    | 'portal'
    | 'cancel'
    | 'resume'
    | 'switch'
    | 'preview'
    | 'reconcile'
  plan?: Plan
  version?: string
  confirmed?: boolean
}
export const billingIpc = {
  status: () => invoke<BillingStatus>('cloud_billing_read', { plans: false }),
  plans: () =>
    invoke<{ plans: Price[] }>('cloud_billing_read', { plans: true }),
  action: <T = { accepted?: boolean; opened?: boolean }>(
    operation: BillingOperation,
  ) =>
    invoke<T>('cloud_billing_action', {
      plan: null,
      version: null,
      confirmed: false,
      ...operation,
    }),
}
export function billingError(error: unknown): string {
  const code = typeof error === 'string' ? error : ''
  const messages: Record<string, string> = {
    billing_checkout_uncertain:
      'Checkout creation could not be confirmed. Do not pay again. Contact support to reconcile the existing transaction; local features are unchanged.',
    billing_activation_pending:
      'Payment confirmation is pending. Refresh subscription status; do not start another purchase.',
    billing_checkout_already_pending:
      'Another plan already has an open checkout. Finish or cancel it in Paddle, then refresh status.',
    billing_cancel_before_deletion:
      'Cancel your Paddle subscription first. Data deletion is blocked until cancellation takes effect, not just scheduled. Manage the subscription in Paddle or wait until its paid period ends.',
    billing_reconcile_throttled:
      'Please wait 30 seconds before refreshing Paddle again.',
    billing_preview_stale:
      'The subscription changed after this preview. Review a fresh preview before confirming.',
    billing_resume_unavailable:
      'This subscription cannot resume here. Use Paddle management to review it.',
    billing_switch_unavailable:
      'Plan switching is unavailable in this state. Use Paddle management.',
    billing_cancel_requires_portal:
      'Review cancellation in Paddle management for this subscription state.',
    billing_browser_unavailable:
      'The browser could not open. Reopening checkout reuses its transaction; it does not create another purchase.',
  }
  return (
    messages[code] ??
    'Billing could not complete. Refresh status before retrying a change. Local backups and all other local features remain available.'
  )
}
export function money(amount: string, currency: string): string {
  if (!/^\d{1,12}$/.test(amount) || !/^[A-Z]{3}$/.test(currency))
    throw new Error('Invalid price')
  const format = new Intl.NumberFormat(undefined, {
    style: 'currency',
    currency,
  })
  const digits = format.resolvedOptions().maximumFractionDigits ?? 2
  return format.format(Number(amount) / 10 ** digits)
}
