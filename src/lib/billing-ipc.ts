import { invoke } from '@tauri-apps/api/core'
export type Tier = 'cloud' | 'plus'
export type Plan = `${Tier}_${'monthly' | 'yearly'}`
export type Level = 'free_account' | Tier
export interface BillingStatus {
  configured: boolean
  environment: 'sandbox' | 'live' | null
  plan: string
  tier?: Tier | 'unsupported' | null
  level?: Level
  status: string
  periodEnd?: number | null
  cancelAtEnd?: boolean
  subscriptionReference?: string | null
  lastUpdated?: number | null
  pendingCheckout?: string | null
}
export interface Limits {
  quotaBytes: number
  deviceLimit: number
  historyDays: number
}
export interface Price extends Limits {
  plan: Plan
  tier: Tier
  amount: string
  currency: string
  interval: string
}
export interface Preview {
  plan: Plan
  // An upgrade or an interval change (D7) is charged now; a same-interval
  // downgrade is billed with the next period.
  charge: 'now' | 'next_billing_period'
  amount: string
  // Unused time Paddle credits to the balance, in minor units ('0' when none).
  credit?: string
  // F33: Paddle refused the immediate charge as below its minimum because the
  // credit balance covers it; any difference goes on the next bill.
  creditCovers?: boolean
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
    billing_change_rejected:
      'Paddle declined this change, so nothing changed and nothing was charged. Refresh status, then try again later or use Paddle management; local features are unchanged.',
    billing_checkout_rejected:
      'Paddle declined to start this checkout, so nothing was charged. You can try again later; local features are unchanged.',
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
export const TIER_NAMES: Record<Tier, string> = {
  cloud: 'Cloud',
  plus: 'Cloud Plus',
}
export function tierOf(plan: string): Tier | null {
  const tier = plan.split('_')[0]
  return tier === 'cloud' || tier === 'plus' ? tier : null
}
export function planName(plan: string): string {
  const tier = tierOf(plan),
    interval = plan.split('_')[1]
  if (tier && (interval === 'monthly' || interval === 'yearly'))
    return `${TIER_NAMES[tier]} ${interval}`
  return plan === 'free' ? 'Free account' : plan
}
export function levelName(level: Level | undefined, granted = false): string {
  if (granted && (level === 'cloud' || level === 'plus'))
    return `${level === 'plus' ? 'Plus' : 'Cloud'} (granted)`
  return level === 'cloud' || level === 'plus'
    ? TIER_NAMES[level]
    : 'Free account'
}
export function historyText(days: number): string {
  return days % 365 === 0 && days >= 365
    ? `${days / 365}-year history`
    : `${days}-day history`
}
export function gibibytes(bytes: number): string {
  const value = bytes / 1024 ** 3
  // D46: binary units, labelled as Windows labels them ("10 GB").
  return `${Number.isInteger(value) ? value : value.toFixed(1)} GB`
}
export function limitsText(limits: Limits): string {
  return `${gibibytes(limits.quotaBytes)} · ${limits.deviceLimit} PCs · ${historyText(limits.historyDays)}`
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
