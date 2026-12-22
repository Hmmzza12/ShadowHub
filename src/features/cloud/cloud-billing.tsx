import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Button } from '@/components/feedback/button'
import {
  SettingRow,
  SettingsSection,
  Segmented,
} from '@/features/settings/settings-controls'
import { authIpc, maskEmail } from '@/lib/auth-ipc'
import { cn } from '@/lib/utils'
import '@/features/settings/saves-pages.css'
import {
  billingIpc as ipc,
  billingError,
  gibibytes,
  historyText,
  limitsText,
  money,
  planName,
  TIER_NAMES,
  tierOf,
  type BillingOperation,
  type Plan,
  type Preview,
} from '@/lib/billing-ipc'

type Interval = 'monthly' | 'yearly'

function previewText(preview: Preview, current: string): string {
  const name = planName(preview.plan),
    amount = money(preview.amount, preview.currency),
    on = preview.billingDate
      ? ` on ${new Date(preview.billingDate).toLocaleDateString()}`
      : ''
  const from = tierOf(current),
    to = tierOf(preview.plan),
    lower =
      ' Your new limits apply now. Nothing in your Cloud is deleted: if you are above the new storage or PC limit, uploads pause until you are under it, and older history stays available to restore.'
  if (from === 'cloud' && to === 'plus' && preview.creditCovers)
    return `Upgrade to ${name}? Your credit balance covers this upgrade. Any difference is settled on your next bill.`
  if (from === 'cloud' && to === 'plus')
    return `Upgrade to ${name}? Paddle charges ${amount} now for the rest of this billing period, then renews at the ${name} price. If that payment fails, nothing changes.`
  // D7: an interval switch is charged or credited now; the tier's limits follow
  // the tier, not the interval.
  if (preview.charge === 'now') {
    const limits = from === to ? ' Your limits stay the same.' : lower
    // F24: Paddle charges the new price and credits unused time separately, so
    // the credit is named only when Paddle reports one.
    const credit =
      preview.credit && /^[1-9]\d*$/.test(preview.credit)
        ? ` Unused time (${money(preview.credit, preview.currency)}) is credited to your Paddle balance.`
        : ''
    const year = preview.plan.endsWith('_yearly')
      ? ' Your year starts today.'
      : ''
    return `Change to ${name}? Charged now: ${amount}.${credit}${year}${limits} If that payment fails, nothing changes.`
  }
  if (from === 'plus' && to === 'cloud')
    return `Change to ${name}? Paddle settles the difference on your next bill, estimated at ${amount}${on}.${lower}`
  return `Switch to ${name}? Paddle estimates the next transaction at ${amount}${on}. Proration is calculated by Paddle and billed at the next billing period. The estimate may change with time or taxes.`
}

// One second more than the server's 30 s reconcile throttle.
export const RECONCILE_POLL_MS = 31000
/** Settings › Plans & billing (Batch F5). Paddle Sandbox shows TEST PAYMENTS. */
export function CloudBilling() {
  const client = useQueryClient()
  const [chosen, choose] = useState<Interval | null>(null)
  const [waiting, setWaiting] = useState(false)
  const [notice, setNotice] = useState('')
  const [confirm, setConfirm] = useState<{
    text: string
    operation: BillingOperation
  } | null>(null)
  const status = useQuery({
    queryKey: ['cloud', 'billing'],
    queryFn: ipc.status,
    retry: false,
    refetchInterval: waiting ? 3000 : false,
  })
  const plans = useQuery({
    queryKey: ['cloud', 'billing-plans'],
    queryFn: ipc.plans,
    retry: false,
    enabled: !!status.data?.configured,
  })
  const auth = useQuery({
    queryKey: ['auth'],
    queryFn: authIpc.state,
    retry: false,
  })
  const refresh = () => client.invalidateQueries({ queryKey: ['cloud'] })
  const action = useMutation({
    mutationFn: async (operation: BillingOperation) => {
      if (operation.action === 'preview')
        return { operation, preview: await ipc.action<Preview>(operation) }
      await ipc.action(operation)
      return { operation, preview: null }
    },
    onSuccess: async ({ operation, preview }) => {
      if (preview) {
        setConfirm({
          text: previewText(preview, status.data?.plan ?? ''),
          operation: {
            action: 'switch',
            plan: preview.plan,
            version: preview.version,
            confirmed: true,
          },
        })
        return
      }
      setConfirm(null)
      if (operation.action === 'checkout') {
        setWaiting(true)
        setNotice(
          'Checkout opened in your browser. After payment, awaiting verified activation (up to two minutes). Opening checkout is not proof of payment.',
        )
      } else
        setNotice(
          operation.action === 'portal'
            ? 'Paddle management opened. Refresh status after making changes.'
            : 'Server status refreshed. Only verified backend entitlement enables Cloud.',
        )
      await refresh()
    },
    onError: () => setNotice(''),
  })
  // At most four Paddle reconciliations per checkout. Status reads only query D1.
  // Never retry purchases or subscription mutations in this effect. Polls are 31 s
  // apart so they stay outside the server's 30 s reconcile throttle; a throttled
  // poll is a wait, not one of the four attempts.
  useEffect(() => {
    if (!waiting) return
    let active = true,
      inFlight = false,
      attempts = 0
    const timer = setInterval(() => {
      if (inFlight || attempts >= 4) return
      attempts++
      inFlight = true
      void ipc
        .action({ action: 'reconcile' })
        .then(() => client.invalidateQueries({ queryKey: ['cloud'] }))
        .catch((error: unknown) => {
          if (error === 'billing_reconcile_throttled') attempts--
          /* Explicit refresh remains available; no payment is repeated. */
        })
        .finally(() => {
          inFlight = false
        })
    }, RECONCILE_POLL_MS)
    const stop = setTimeout(
      () => {
        if (active) {
          setWaiting(false)
          setNotice(
            'Automatic activation checks ended. Review subscription status or refresh manually if confirmation is delayed. Do not pay again.',
          )
        }
      },
      RECONCILE_POLL_MS * 4 + 1000,
    )
    return () => {
      active = false
      clearInterval(timer)
      clearTimeout(stop)
    }
  }, [waiting, client])
  const s = status.data,
    busy = action.isPending
  const ask = (text: string, operation: BillingOperation) => {
    action.reset()
    setConfirm({ text, operation: { ...operation, confirmed: true } })
  }
  // A running subscription, if any; a cancelled one buys again from the cards.
  const current =
    s?.subscriptionReference && s.status !== 'canceled' ? s.plan : null
  const currentTier = current ? tierOf(current) : null
  const ownInterval: Interval = s?.plan.endsWith('_yearly')
    ? 'yearly'
    : 'monthly'
  const shown = chosen ?? ownInterval
  const offers = plans.data?.plans ?? []
  const offer = (plan: Plan) => offers.find((p) => p.plan === plan)
  const saving = Math.max(
    0,
    ...(['cloud', 'plus'] as const).map((tier) => {
      const month = offer(`${tier}_monthly`),
        year = offer(`${tier}_yearly`)
      return month && year
        ? Math.floor(
            100 - (Number(year.amount) / (Number(month.amount) * 12)) * 100,
          )
        : 0
    }),
  )
  const yearly = (['cloud', 'plus'] as const)
    .map((tier) => offer(`${tier}_yearly`))
    .filter((p) => !!p)
  const tierCard = (tier: 'cloud' | 'plus', features: string[]) => {
    const p = offer(`${tier}_${shown}`)
    const own = currentTier === tier
    let button = null
    if (p && s?.configured) {
      if (!current)
        button = (
          <Button
            variant={tier === 'cloud' ? 'primary' : 'secondary'}
            aria-label={`Choose ${planName(p.plan)}`}
            disabled={busy || waiting}
            onClick={() =>
              ask(
                `Open ${planName(p.plan)} checkout in your browser? ${money(p.amount, p.currency)} per ${p.interval}, tax included (${limitsText(p)}). Review the final price and renewal terms in Paddle before paying. Local features do not require a subscription.`,
                { action: 'checkout', plan: p.plan },
              )
            }
          >
            Choose {TIER_NAMES[tier]}
          </Button>
        )
      else if (current === p.plan)
        button = s.subscriptionReference ? (
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() =>
              ask(
                'Open Paddle in your browser to manage your plan? No payment details are collected by SHADOW HUB.',
                { action: 'portal' },
              )
            }
          >
            Manage plan
          </Button>
        ) : null
      else
        button = (
          <Button
            variant={tier === 'plus' ? 'primary' : 'secondary'}
            disabled={busy || s.status !== 'active' || !!s.cancelAtEnd}
            onClick={() => action.mutate({ action: 'preview', plan: p.plan })}
          >
            {currentTier === 'cloud' && tier === 'plus' && shown === ownInterval
              ? 'Upgrade to Cloud Plus'
              : `Switch to ${planName(p.plan)}`}
          </Button>
        )
    }
    return (
      <li className={cn('sh-pc', own && 'sh-pc--on')}>
        <span className="sh-pc__n">
          {TIER_NAMES[tier]}
          {own ? (
            <span className="sh-set-chip sh-set-chip--accent">CURRENT</span>
          ) : null}
        </span>
        <span className="sh-pc__p">
          {p ? (
            <>
              {money(p.amount, p.currency)}{' '}
              <small>/ {p.interval}, tax included</small>
            </>
          ) : (
            <small>Price shown by Paddle</small>
          )}
        </span>
        <ul>
          {[
            ...(p
              ? [
                  `Up to ${p.deviceLimit} PCs`,
                  `${gibibytes(p.quotaBytes)} · ${historyText(p.historyDays)}`,
                ]
              : []),
            ...features,
          ].map((feature) => (
            <li key={feature}>
              <b aria-hidden="true">✓</b>
              {feature}
            </li>
          ))}
        </ul>
        <span className="sh-pc__a">{button}</span>
      </li>
    )
  }
  return (
    <>
      {status.isPending && (
        <p className="sh-set-note" role="status">
          Loading billing status…
        </p>
      )}
      {(status.error as unknown) === 'cloud_not_connected' ? (
        <p className="sh-set-note">
          Sign in under Account &amp; security to see prices and choose a Cloud
          plan. Everything local stays free without an account.
        </p>
      ) : status.error ? (
        <p className="sh-set-error" role="alert">
          {billingError(status.error)}
        </p>
      ) : null}
      <div className="sh-plans-bar">
        <Segmented
          label="Billing interval"
          value={shown}
          options={[
            ['monthly', 'Monthly'],
            [
              'yearly',
              saving > 0 ? `Yearly · save up to ${saving}%` : 'Yearly',
            ],
          ]}
          onChange={choose}
        />
        {shown === 'monthly' && yearly.length ? (
          <span className="sh-set-note sh-plans-bar__note">
            Yearly:{' '}
            {yearly
              .map(
                (p) =>
                  `${tierOf(p.plan) === 'plus' ? 'Cloud Plus' : 'Cloud'} ${money(p.amount, p.currency)}`,
              )
              .join(', ')}
          </span>
        ) : null}
        {s?.configured ? (
          <span className="sh-set-note sh-plans-bar__note">
            {auth.data?.email
              ? `Signed in as ${maskEmail(auth.data.email)} · `
              : ''}
            {auth.data?.email ? 'prices' : 'Prices'} come from Paddle
          </span>
        ) : null}
        {s?.environment === 'sandbox' ? (
          <span className="sh-set-chip sh-set-chip--accent sh-plans-bar__test">
            TEST PAYMENTS
          </span>
        ) : null}
      </div>
      {s && !s.configured && (
        <p className="sh-set-note">
          Billing is not configured. No checkout is available. Local features
          are unaffected.
        </p>
      )}
      {s?.configured && plans.isPending && (
        <p className="sh-set-note" role="status">
          Loading prices from Paddle…
        </p>
      )}
      {plans.error && (
        <p className="sh-set-error" role="alert">
          Prices are unavailable. No estimated or placeholder price will be
          charged.
        </p>
      )}
      <ul className="sh-plans" aria-label="Plans">
        <li className={cn('sh-pc', !current && 'sh-pc--on')}>
          <span className="sh-pc__n">
            Free
            {!current ? (
              <span className="sh-set-chip sh-set-chip--accent">CURRENT</span>
            ) : null}
          </span>
          <span className="sh-pc__p">
            {offers[0] ? money('0', offers[0].currency) : 'Free'}
          </span>
          <ul>
            {[
              'Everything local, forever',
              'Backups on this PC',
              'Collections, Shadow Mode, themes',
            ].map((feature) => (
              <li key={feature}>
                <b aria-hidden="true">✓</b>
                {feature}
              </li>
            ))}
          </ul>
          <span className="sh-pc__a">
            {current &&
              (s?.status === 'active' || s?.status === 'past_due') &&
              !s.cancelAtEnd && (
                <Button
                  variant="ghost"
                  disabled={busy}
                  onClick={() =>
                    ask(
                      'Cancel renewal at the end of the paid period? Cloud access continues until then, followed by download-only grace. Local backups stay free.',
                      { action: 'cancel' },
                    )
                  }
                >
                  Cancel Cloud…
                </Button>
              )}
            {current && s?.status === 'active' && s.cancelAtEnd && (
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() =>
                  ask(
                    'Resume recurring billing by removing the scheduled cancellation?',
                    { action: 'resume' },
                  )
                }
              >
                Resume renewal
              </Button>
            )}
          </span>
        </li>
        {tierCard('cloud', [
          'Game saves kept the same on your PCs',
          'Library: favorites, hidden games, status, edits, artwork choices and play time',
          'Theme, layout and reduce motion',
          'Encrypted on your PC before it is sent',
        ])}
        {tierCard('plus', [
          'Everything in Cloud',
          'Restore points · 10 per game',
          'Plus badge',
        ])}
      </ul>

      {confirm && (
        <div
          className="sh-alert sh-alert--warning"
          role="alertdialog"
          aria-label="Confirm billing action"
        >
          <span>{confirm.text}</span>
          <span className="sh-alert__actions">
            <Button
              variant="ghost"
              data-safe-choice
              disabled={busy}
              onClick={() => setConfirm(null)}
            >
              Keep unchanged
            </Button>
            <Button
              variant="primary"
              disabled={busy}
              onClick={() => action.mutate(confirm.operation)}
            >
              Confirm billing action
            </Button>
          </span>
        </div>
      )}
      {busy && (
        <p className="sh-set-note" role="status">
          Contacting billing service…
        </p>
      )}
      {action.error && (
        <p className="sh-set-error" role="alert">
          {billingError(action.error)}
        </p>
      )}
      {notice && (
        <p className="sh-set-note" role="status">
          {notice}
        </p>
      )}

      {s?.configured && (
        <SettingsSection title="Billing">
          <SettingRow
            title={`${s.environment === 'sandbox' ? 'SANDBOX / TEST — test payments only' : 'LIVE billing'} · Plan: ${planName(s.plan)}`}
            description={
              <>
                Status: {s.status}
                {s.cancelAtEnd ? ' · Cancellation scheduled' : ''}
                {s.periodEnd
                  ? ` · ${s.cancelAtEnd || s.status === 'canceled' ? 'Paid period ends' : 'Billing period end'}: ${new Date(s.periodEnd).toLocaleString()}`
                  : ''}
              </>
            }
          >
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() => action.mutate({ action: 'reconcile' })}
            >
              Refresh subscription status
            </Button>
          </SettingRow>
          {s.pendingCheckout && (
            <SettingRow
              title="Checkout in progress"
              description={`Existing checkout: ${s.pendingCheckout}. Do not purchase twice. Refresh after completing payment.`}
            />
          )}
          <SettingRow
            title="Payments and invoices"
            description="Handled by Paddle, our reseller. SHADOW HUB never sees your card."
          >
            {s.subscriptionReference ? (
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() =>
                  ask(
                    'Open Paddle’s billing page in your browser to manage payment details, invoices and your subscription? No payment details are collected by SHADOW HUB.',
                    { action: 'portal' },
                  )
                }
              >
                Open Paddle portal ↗
              </Button>
            ) : (
              <span className="sh-glist__muted">No subscription</span>
            )}
          </SettingRow>
          <SettingRow
            title="Switching plans"
            description="Takes effect right away. Paddle shows the exact amount before you confirm."
          />
        </SettingsSection>
      )}
      <p className="sh-set-note">Local backups are free; only Cloud is paid.</p>
      {s?.configured && (
        <details className="sh-set-more">
          <summary>Billing support references</summary>
          <p className="sh-set-note">
            Provider: Paddle · Reference: {s.subscriptionReference ?? 'None'} ·
            Last verified:{' '}
            {s.lastUpdated
              ? new Date(s.lastUpdated).toLocaleString()
              : 'Not yet'}
          </p>
        </details>
      )}
    </>
  )
}
