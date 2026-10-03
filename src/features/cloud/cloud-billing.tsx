import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  billingIpc as ipc,
  billingError,
  money,
  type BillingOperation,
  type Preview,
} from '@/lib/billing-ipc'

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
          text: `Switch to ${preview.plan}? Paddle estimates the next transaction at ${money(preview.amount, preview.currency)}${preview.billingDate ? ` on ${new Date(preview.billingDate).toLocaleDateString()}` : ''}. Proration is calculated by Paddle and billed at the next billing period. The estimate may change with time or taxes.`,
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
  // Never retry purchases or subscription mutations in this effect.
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
        .catch(() => {
          /* Explicit refresh remains available; no payment is repeated. */
        })
        .finally(() => {
          inFlight = false
        })
    }, 30000)
    const stop = setTimeout(() => {
      if (active) {
        setWaiting(false)
        setNotice(
          'Automatic activation checks ended. Review subscription status or refresh manually if confirmation is delayed. Do not pay again.',
        )
      }
    }, 121000)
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
              ? 'SANDBOX / TEST — no live subscription'
              : 'LIVE billing'}{' '}
            · Plan: {s.plan} · Status: {s.status}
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
              {offers ? 'Hide plans' : 'View monthly / yearly plans'}
            </button>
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
              {plans.data?.plans.map((p) => (
                <div className="association-row" key={p.plan}>
                  <span>
                    {p.plan === 'monthly' ? 'Monthly' : 'Yearly'} —{' '}
                    {money(p.amount, p.currency)} / {p.interval} base price.
                    Final localized price and tax are shown by Paddle.
                  </span>
                  {!s.subscriptionReference || s.status === 'canceled' ? (
                    <button
                      className="settings-button"
                      disabled={busy || waiting}
                      onClick={() =>
                        ask(
                          `Open ${p.plan} recurring Cloud checkout in your browser? Base price: ${money(p.amount, p.currency)} per ${p.interval}. Review the final price, tax and renewal terms in Paddle before paying. Local features do not require a subscription.`,
                          { action: 'checkout', plan: p.plan },
                        )
                      }
                    >
                      Subscribe {p.plan}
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
                      Preview {p.plan} switch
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
