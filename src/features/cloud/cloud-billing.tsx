import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  billingIpc as ipc,
  billingError,
  limitsText,
  money,
  planName,
  tierOf,
  type BillingOperation,
  type Plan,
  type Preview,
} from '@/lib/billing-ipc'

// Yearly first within each tier: the yearly plans are the promoted ones.
const ORDER: Plan[] = [
  'cloud_yearly',
  'cloud_monthly',
  'plus_yearly',
  'plus_monthly',
]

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
export function CloudBilling() {
  const client = useQueryClient()
  const [offers, setOffers] = useState(false)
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
    enabled: offers && !!status.data?.configured,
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
  return (
    <section aria-labelledby="billing-title">
      <h3 id="billing-title">Cloud subscription</h3>
      <p>LOCAL BACKUPS — FREE · CLOUD SYNC — PAID</p>
      <p>
        Encrypted save synchronization across PCs. All local functionality stays
        free.
      </p>
      {status.isPending && <p role="status">Loading billing status…</p>}
      {status.error && <p role="alert">{billingError(status.error)}</p>}
      {s && !s.configured && (
        <p>
          Billing is not configured. No checkout is available. Local features
          are unaffected.
        </p>
      )}
      {s?.configured && (
        <>
          <p>
            {s.environment === 'sandbox'
              ? 'SANDBOX / TEST — test payments only'
              : 'LIVE billing'}{' '}
            · Plan: {planName(s.plan)} · Status: {s.status}
            {s.cancelAtEnd ? ' · Cancellation scheduled' : ''}
          </p>
          {s.periodEnd && (
            <p>
              {s.cancelAtEnd || s.status === 'canceled'
                ? 'Paid period ends'
                : 'Billing period end'}
              : {new Date(s.periodEnd).toLocaleString()}
            </p>
          )}
          {s.pendingCheckout && (
            <p role="status">
              Existing checkout: {s.pendingCheckout}. Do not purchase twice.
              Refresh after completing payment.
            </p>
          )}
          <div className="settings-actions">
            <button
              className="settings-button secondary"
              disabled={busy}
              onClick={() => action.mutate({ action: 'reconcile' })}
            >
              Refresh subscription status
            </button>
            <button
              className="settings-button secondary"
              disabled={busy}
              onClick={() => setOffers(!offers)}
            >
              {offers ? 'Hide plans' : 'View plans'}
            </button>
            {s.tier === 'cloud' && s.status === 'active' && !s.cancelAtEnd && (
              <button
                className="settings-button"
                disabled={busy}
                onClick={() =>
                  action.mutate({
                    action: 'preview',
                    plan: s.plan.endsWith('_yearly')
                      ? 'plus_yearly'
                      : 'plus_monthly',
                  })
                }
              >
                Upgrade to Cloud Plus
              </button>
            )}
            {s.subscriptionReference && (
              <>
                <button
                  className="settings-button secondary"
                  disabled={busy}
                  onClick={() =>
                    ask(
                      'Open Paddle in your browser to manage payment details and your subscription? No payment details are collected by SHADOW HUB.',
                      { action: 'portal' },
                    )
                  }
                >
                  Manage subscription
                </button>
                {(s.status === 'active' || s.status === 'past_due') &&
                  !s.cancelAtEnd && (
                    <button
                      className="settings-button secondary"
                      disabled={busy}
                      onClick={() =>
                        ask(
                          'Cancel renewal at the end of the paid period? Cloud access continues until then, followed by download-only grace. Local backups stay free.',
                          { action: 'cancel' },
                        )
                      }
                    >
                      Cancel renewal
                    </button>
                  )}
                {s.status === 'active' && s.cancelAtEnd && (
                  <button
                    className="settings-button secondary"
                    disabled={busy}
                    onClick={() =>
                      ask(
                        'Resume recurring billing by removing the scheduled cancellation?',
                        { action: 'resume' },
                      )
                    }
                  >
                    Resume renewal
                  </button>
                )}
              </>
            )}
          </div>
          {offers && (
            <>
              {plans.isPending && (
                <p role="status">Loading prices from Paddle…</p>
              )}
              {plans.error && (
                <p role="alert">
                  Prices are unavailable. No estimated or placeholder price will
                  be charged.
                </p>
              )}
              {plans.data?.plans
                .slice()
                .sort((a, b) => ORDER.indexOf(a.plan) - ORDER.indexOf(b.plan))
                .map((p) => (
                  <div className="association-row" key={p.plan}>
                    <span>
                      {planName(p.plan)} — {money(p.amount, p.currency)} /{' '}
                      {p.interval}, tax included. {limitsText(p)}.
                      {p.plan.endsWith('_yearly') ? ' Best value.' : ''}
                    </span>
                    {!s.subscriptionReference || s.status === 'canceled' ? (
                      <button
                        className="settings-button"
                        disabled={busy || waiting}
                        onClick={() =>
                          ask(
                            `Open ${planName(p.plan)} checkout in your browser? ${money(p.amount, p.currency)} per ${p.interval}, tax included (${limitsText(p)}). Review the final price and renewal terms in Paddle before paying. Local features do not require a subscription.`,
                            { action: 'checkout', plan: p.plan },
                          )
                        }
                      >
                        Subscribe {planName(p.plan)}
                      </button>
                    ) : (
                      <button
                        className="settings-button secondary"
                        disabled={
                          busy ||
                          s.status !== 'active' ||
                          s.cancelAtEnd ||
                          s.plan === p.plan
                        }
                        onClick={() =>
                          action.mutate({ action: 'preview', plan: p.plan })
                        }
                      >
                        Preview change to {planName(p.plan)}
                      </button>
                    )}
                  </div>
                ))}
            </>
          )}
          <details>
            <summary>Billing support references</summary>
            <p>
              Provider: Paddle · Reference: {s.subscriptionReference ?? 'None'}{' '}
              · Last verified:{' '}
              {s.lastUpdated
                ? new Date(s.lastUpdated).toLocaleString()
                : 'Not yet'}
            </p>
          </details>
        </>
      )}
      {confirm && (
        <fieldset className="settings-form">
          <legend>Confirm billing action</legend>
          <p>{confirm.text}</p>
          <div className="settings-actions">
            <button
              className="settings-button"
              disabled={busy}
              onClick={() => action.mutate(confirm.operation)}
            >
              Confirm billing action
            </button>
            <button
              className="settings-button secondary"
              disabled={busy}
              onClick={() => setConfirm(null)}
            >
              Keep unchanged
            </button>
          </div>
        </fieldset>
      )}
      {busy && <p role="status">Contacting billing service…</p>}
      {action.error && <p role="alert">{billingError(action.error)}</p>}
      {notice && <p role="status">{notice}</p>}
    </section>
  )
}
