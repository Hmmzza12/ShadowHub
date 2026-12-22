import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { Button } from '@/components/feedback/button'
import {
  cloudIpc as ipc,
  cloudError,
  needsReauthentication,
  pollUnlessSessionEnded,
  REAUTHENTICATED_EVENT,
  SENSITIVE_SIGN_IN_ID,
  type CloudAction,
  type CloudAccount,
} from '@/lib/cloud-ipc'
import { authIpc, maskEmail } from '@/lib/auth-ipc'
import { historyText, levelName } from '@/lib/billing-ipc'
import { parseRecovery, recoveryWords } from '@/lib/recovery-key'
import {
  Chip,
  RowActions,
  SettingRow,
  SettingsSection,
  Toggle,
} from '@/features/settings/settings-controls'
import { CloudSaves } from './cloud-saves'
import { LibrarySync } from './library-sync'
import { AccountSettings } from './account-settings'
import '@/features/settings/saves-pages.css'

/** Sizes as Windows shows them: 1024-based, "10 GB" for a 10 GiB quota (D46). */
function cloudSize(bytes: number) {
  if (bytes < 1024 ** 2) return `${Math.max(0, Math.round(bytes / 1024))} KB`
  if (bytes < 1024 ** 3) return `${Math.round(bytes / 1024 ** 2)} MB`
  const value = bytes / 1024 ** 3
  return `${Number.isInteger(value) ? value : value.toFixed(1)} GB`
}

interface Confirm {
  /** The question, in plain words. */
  text: string
  /** The confirming button. */
  label: string
  action: CloudAction
}

/**
 * Cloud actions with a second, explicit confirmation. A sensitive action refused
 * for an old sign-in is remembered (where it was and, unless it carried a typed
 * key, how to run it again) and finishes once after a fresh sign-in.
 */
function useCloudActions() {
  const client = useQueryClient()
  const [confirm, setConfirm] = useState<Confirm | null>(null)
  const [notice, setNotice] = useState('')
  const action = useMutation({
    mutationFn: async (operation: () => Promise<void>) => operation(),
    onSuccess: async () => {
      setNotice('Cloud settings updated.')
      setConfirm(null)
      await client.invalidateQueries({ queryKey: ['cloud'] })
    },
    onError: () => setNotice(''),
  })
  const [retry, setRetry] = useState<{
    where: 'recovery' | 'confirm'
    run: (() => Promise<void>) | null
  } | null>(null)
  const sensitive = (
    where: 'recovery' | 'confirm',
    run: () => Promise<void>,
    repeatable = true,
  ) => {
    setRetry(null)
    action.mutate(run, {
      onError: (error) => {
        if (needsReauthentication(error))
          setRetry({ where, run: repeatable ? run : null })
      },
    })
  }
  useEffect(() => {
    const finish = () => {
      if (!retry?.run) return setRetry(null)
      sensitive(retry.where, retry.run)
    }
    window.addEventListener(REAUTHENTICATED_EVENT, finish)
    return () => window.removeEventListener(REAUTHENTICATED_EVENT, finish)
  })
  const ask = (next: Confirm) => {
    action.reset()
    setRetry(null)
    setConfirm(next)
  }
  return {
    action,
    confirm,
    ask,
    cancel: () => {
      setConfirm(null)
      setRetry(null)
    },
    notice,
    retry,
    sensitive,
    send: (value: CloudAction) => action.mutate(() => ipc.action(value)),
  }
}
type CloudActions = ReturnType<typeof useCloudActions>

/** The second confirmation, shown in place, with the sign-in-again notice. */
function ConfirmPanel({
  actions,
  busy,
  onSignIn,
}: {
  actions: CloudActions
  busy: boolean
  onSignIn: () => void
}) {
  const { confirm } = actions
  if (!confirm) return null
  return (
    <div
      className="sh-alert sh-alert--warning sh-alert--stack"
      role="alertdialog"
      aria-label="Confirm Cloud action"
    >
      <span>{confirm.text}</span>
      <span className="sh-alert__actions">
        <Button variant="ghost" data-safe-choice onClick={actions.cancel}>
          Cancel
        </Button>
        <Button
          variant="primary"
          disabled={busy}
          onClick={() =>
            actions.sensitive('confirm', () => ipc.action(confirm.action))
          }
        >
          {confirm.label}
        </Button>
      </span>
      {actions.retry?.where === 'confirm' && (
        <ReauthNotice automatic onSignIn={onSignIn} />
      )}
    </div>
  )
}

function Feedback({ actions }: { actions: CloudActions }) {
  return (
    <>
      {actions.action.isPending && (
        <p className="sh-set-note" role="status">
          Updating Cloud settings…
        </p>
      )}
      {actions.action.error && !actions.retry && (
        <p className="sh-set-error" role="alert">
          {cloudError(actions.action.error)}
        </p>
      )}
      {actions.notice && (
        <p className="sh-set-note" role="status">
          {actions.notice}
        </p>
      )}
    </>
  )
}

/**
 * The account sign-in, opened in place when a sensitive action needs a fresh
 * sign-in, so the action can finish here without leaving the page.
 */
function useSignInAgain() {
  const [shown, setShown] = useState(false)
  useEffect(() => {
    if (shown) openSensitiveSignIn()
  }, [shown])
  return {
    shown,
    open: () => {
      if (shown) openSensitiveSignIn()
      else setShown(true)
    },
  }
}

/** Settings › Cloud & devices (Batch F4, F7). */
export function CloudSettings() {
  const navigate = useNavigate()
  const view = useQuery({
    queryKey: ['cloud', 'view'],
    queryFn: ipc.view,
    retry: false,
    refetchInterval: 3000,
  })
  const connected = !!view.data?.account
  const status = useQuery({
    queryKey: ['cloud', 'status'],
    queryFn: ipc.status,
    enabled: connected,
    retry: false,
    refetchInterval: pollUnlessSessionEnded(30000),
  })
  const devices = useQuery({
    queryKey: ['cloud', 'devices'],
    queryFn: ipc.devices,
    enabled: connected,
    retry: false,
  })
  const actions = useCloudActions()
  const signIn = useSignInAgain()
  const [recovery, setRecovery] = useState('')
  const [unlock, setUnlock] = useState('')
  const [saved, setSaved] = useState(false)
  const [copied, setCopied] = useState(false)
  const words = recovery ? recoveryWords(recovery) : null
  const [unlockError, setUnlockError] = useState<string | null>(null)
  // G8 "Save as a file…": Windows' Save dialog; nothing is saved anywhere on its own.
  const saveFile = useMutation({
    mutationFn: (value: string[]) => ipc.saveKeyFile(value),
  })
  const busy = actions.action.isPending || !!view.data?.busy
  const account = view.data?.account
  const grace = status.data?.access_state === 'grace'
  const level = status.data?.level,
    paid = level === 'cloud' || level === 'plus'
  const days = status.data?.history_days ?? 30
  // Above a limit (usually after a downgrade) uploads pause; nothing is deleted.
  const overLimit =
    paid &&
    !!status.data &&
    (status.data.used_bytes > status.data.quota_bytes ||
      (status.data.devices_in_use ?? 0) > (status.data.device_limit ?? 0))
  const go = (page: string) =>
    void navigate({ to: '/settings', search: { page } })
  const used = status.data?.used_bytes ?? 0
  const quota = status.data?.quota_bytes ?? 0
  const live = (devices.data ?? []).filter((d) => !d.revoked)

  return (
    <>
      {view.isPending && (
        <div
          className="sh-sum sh-sum--loading"
          aria-busy="true"
          aria-label="Loading Cloud"
        />
      )}
      {view.error && (
        <p className="sh-set-error" role="alert">
          {cloudError(view.error)}
        </p>
      )}

      {view.data && !connected && (
        <div className="sh-cloud-intro">
          <div>
            <h2 className="sh-cloud-intro__title">Cloud is off on this PC</h2>
            <p className="sh-cloud-intro__text">
              Everything local stays free forever. Cloud is the optional paid
              part: your saves and library follow you to your other PCs.
            </p>
            {__CLOUD_ENDPOINT__ ? null : (
              <p className="sh-set-note">
                This version of SHADOW HUB can’t sign in to Cloud yet.
              </p>
            )}
            <div className="sh-set-actions">
              {__CLOUD_ENDPOINT__ ? (
                <Button variant="primary" onClick={() => go('account')}>
                  Sign in
                </Button>
              ) : null}
              <Button onClick={() => go('plans')}>See plans</Button>
            </div>
          </div>
          <ul className="sh-cloud-intro__list" aria-label="What Cloud does">
            {[
              'Saves uploaded after you play, with older versions to restore',
              'Favorites, statuses, your edits, artwork choices and play time synced',
              'Encrypted on this PC before upload',
              'Cancel any time: your local data never goes away',
            ].map((line) => (
              <li key={line}>
                <b aria-hidden="true">✓</b>
                {line}
              </li>
            ))}
          </ul>
        </div>
      )}

      {connected && (
        <>
          {status.error && (
            <p className="sh-set-error" role="alert">
              {cloudError(status.error)}
            </p>
          )}
          <div className="sh-sum" role="group" aria-label="Cloud summary">
            <div className="sh-sum__card">
              <div className="sh-sum__k">PLAN</div>
              <div className="sh-sum__v">
                {status.data ? levelName(level, status.data.granted) : '…'}
              </div>
              <div className="sh-sum__m">
                {status.data?.granted && status.data.grant_ends_at
                  ? `Until ${new Date(status.data.grant_ends_at).toLocaleDateString()} · `
                  : paid && status.data && !grace
                    ? `${historyText(days)} · `
                    : ''}
                <button
                  type="button"
                  className="sh-set-link"
                  onClick={() => go('plans')}
                >
                  Plans & billing
                </button>
              </div>
            </div>
            <div className="sh-sum__card">
              <div className="sh-sum__k">STORAGE</div>
              <div className="sh-sum__v">
                {status.data ? cloudSize(used) : '…'}
              </div>
              {status.data && quota > 0 ? (
                <>
                  <div className="sh-sum__m">of {cloudSize(quota)}</div>
                  <div
                    className="sh-sum__bar"
                    role="meter"
                    aria-label="Cloud storage used"
                    aria-valuemin={0}
                    aria-valuemax={quota}
                    aria-valuenow={Math.min(used, quota)}
                    aria-valuetext={`${cloudSize(used)} of ${cloudSize(quota)}`}
                  >
                    <i
                      style={{
                        width: `${Math.min(100, (used / quota) * 100)}%`,
                      }}
                    />
                  </div>
                </>
              ) : null}
            </div>
            <div className="sh-sum__card">
              <div className="sh-sum__k">THIS PC AND OTHERS</div>
              <div className="sh-sum__v">
                {paid
                  ? `${status.data?.devices_in_use ?? live.length}`
                  : `${live.length}`}
              </div>
              <div className="sh-sum__m">
                {paid
                  ? `of ${status.data?.device_limit ?? 0} PCs`
                  : `${live.length === 1 ? 'PC' : 'PCs'} signed in`}
              </div>
            </div>
          </div>
          <p className="sh-set-note" role="status">
            {!status.data
              ? 'Checking Cloud…'
              : grace
                ? 'Download only'
                : overLimit
                  ? 'Uploads paused'
                  : paid
                    ? account?.recoveryConfirmed
                      ? 'Cloud is on'
                      : 'Waiting for your recovery key'
                    : 'Signed in · no Cloud plan on this account'}
          </p>
          {status.data && !paid && !grace && (
            <div className="sh-plus sh-cloud-off">
              <span className="sh-plus__ic" aria-hidden="true">
                ☁
              </span>
              <span className="sh-plus__text">
                <span className="sh-plus__t">
                  Keep your saves and library on your other PCs
                </span>
                <span className="sh-plus__d">
                  Local backup stays free. A Cloud plan adds encrypted copies of
                  your saves and syncs your library between your PCs.
                </span>
              </span>
              <span className="sh-plus__actions">
                <Button variant="primary" onClick={() => go('plans')}>
                  See plans
                </Button>
              </span>
            </div>
          )}
          {overLimit && (
            <div className="sh-alert sh-alert--warning" role="status">
              <span>
                <b>Uploads are paused:</b> this account is above its plan's
                storage or PC limit. Nothing was deleted; downloads and restores
                still work. Free up Cloud space, remove a PC under Devices, or
                upgrade to Cloud Plus.
              </span>
            </div>
          )}
          {grace && status.data && (
            <div className="sh-alert sh-alert--warning" role="status">
              <span>
                <b>Download only.</b> Recovery deadline:{' '}
                {new Date(
                  status.data.period_end + status.data.grace_days * 86400000,
                ).toLocaleString()}
                . Recover any needed saves before deletion.
              </span>
            </div>
          )}
          {paid && (status.data?.history_protect_before ?? 0) > 0 && (
            <div className="sh-alert sh-alert--warning">
              <span>
                Cloud history from before your plan change is kept and can still
                be restored.
              </span>
              <span className="sh-alert__actions">
                <Button
                  variant="secondary"
                  disabled={busy}
                  onClick={() =>
                    actions.ask({
                      text: `Remove Cloud versions older than your plan's ${historyText(days)} now? The newest version of each save and preserved conflict versions are kept. Local history is unchanged.`,
                      label: 'Trim history',
                      action: { type: 'trim_history', confirmed: true },
                    })
                  }
                >
                  Trim Cloud history to my plan
                </Button>
              </span>
            </div>
          )}

          {account?.recoveryConfirmed ? (
            <>
              <LibrarySync paid={paid} grace={grace} />
              <CloudSaves />
            </>
          ) : (
            <section className="sh-set-sec" aria-labelledby="cloud-syncs">
              <h2 className="sh-set-sec__label" id="cloud-syncs">
                What syncs
              </h2>
              <div className="sh-set-grp sh-glist--empty">
                <p>
                  <b>Nothing syncs yet.</b> Save your recovery key under
                  Encryption first; Cloud never uploads before that.
                </p>
              </div>
            </section>
          )}

          <section className="sh-set-sec" aria-labelledby="cloud-devices">
            <h2 className="sh-set-sec__label" id="cloud-devices">
              Devices · {live.length}
            </h2>
            {devices.error && (
              <p className="sh-set-error" role="alert">
                {cloudError(devices.error)}
              </p>
            )}
            <ul className="sh-set-grp sh-dev-list" aria-label="Devices">
              {devices.data?.map((device) => {
                const here = device.id === account?.deviceId
                return (
                  <li className="sh-dev" key={device.id}>
                    <span className="sh-dev__ic" aria-hidden="true">
                      ▭
                    </span>
                    <span className="sh-dev__text">
                      <span className="sh-dev__t">
                        {device.name}
                        {here ? (
                          <span className="sh-set-chip sh-set-chip--accent">
                            THIS PC
                          </span>
                        ) : null}
                      </span>
                      <span className="sh-dev__d">
                        {device.revoked
                          ? 'Removed'
                          : `Last seen ${new Date(device.last_seen).toLocaleString()}`}
                      </span>
                    </span>
                    {!here && !device.revoked ? (
                      <Button
                        variant="secondary"
                        disabled={busy}
                        onClick={() =>
                          actions.ask({
                            text: `Remove ${device.name}? It is signed out of Cloud and stops syncing. Its saves stay in Cloud, and local saves on that PC remain intact.`,
                            label: 'Remove PC',
                            action: {
                              type: 'revoke_device',
                              device: device.id,
                              confirmed: true,
                            },
                          })
                        }
                      >
                        Remove…
                      </Button>
                    ) : null}
                  </li>
                )
              })}
            </ul>
            <p className="sh-set-note">
              Removing a PC signs it out and stops its syncing. Its saves stay
              in Cloud. To sign out this PC, use Account & security.
            </p>
          </section>

          <ConfirmPanel actions={actions} busy={busy} onSignIn={signIn.open} />

          <SettingsSection title="Encryption">
            <SettingRow
              title="Recovery key"
              description="Only you can read your Cloud saves. Lose every signed-in PC and this key is the only way back in."
            >
              {account?.recoveryConfirmed ? (
                <span className="sh-set-chip">Saved</span>
              ) : (
                <Button
                  variant="primary"
                  disabled={busy}
                  onClick={() =>
                    actions.sensitive('recovery', async () => {
                      setRecovery(await ipc.setupRecovery())
                      setSaved(false)
                    })
                  }
                >
                  Create or resume recovery setup
                </Button>
              )}
            </SettingRow>
            {!account?.recoveryConfirmed && recovery && (
              <div className="sh-set-row sh-set-row--stacked sh-cloud-key">
                <h3 className="sh-cloud-key__h">Save your recovery key</h3>
                <p className="sh-set-note">
                  Your Cloud saves are encrypted so only you can read them. If
                  you ever lose every signed-in PC, this key is the only way
                  back in. We can’t reset it for you.
                </p>
                <RecoveryWords value={recovery} />
                <span className="sh-set-buttons">
                  <Button
                    variant="secondary"
                    onClick={() => {
                      void navigator.clipboard
                        ?.writeText(words?.join(' ') ?? recovery)
                        .then(() => setCopied(true))
                        .catch(() => setCopied(false))
                    }}
                  >
                    {copied ? 'Copied' : 'Copy'}
                  </Button>
                  {words ? (
                    <Button
                      variant="secondary"
                      busy={saveFile.isPending}
                      busyLabel="Saving…"
                      onClick={() => saveFile.mutate(words)}
                    >
                      Save as a file…
                    </Button>
                  ) : null}
                </span>
                {saveFile.data ? (
                  <p className="sh-set-note" role="status">
                    Saved. Keep the file somewhere private, away from this PC if
                    you can.
                  </p>
                ) : null}
                {saveFile.isError ? (
                  <p className="sh-set-error" role="alert">
                    {typeof (saveFile.error as unknown) === 'string'
                      ? String(saveFile.error as unknown)
                      : 'The file could not be saved.'}
                  </p>
                ) : null}
                <label className="sh-cloud-check">
                  <input
                    type="checkbox"
                    checked={saved}
                    onChange={(e) => setSaved(e.target.checked)}
                  />
                  I’ve written it down
                </label>
                <p className="sh-set-note">
                  Never share it. SHADOW HUB will never ask for it by email or
                  chat. It is hidden once you continue.
                </p>
                <span className="sh-set-buttons">
                  <Button
                    variant="primary"
                    disabled={busy || !saved}
                    onClick={() =>
                      actions.sensitive('recovery', async () => {
                        await ipc.action({ type: 'confirm_recovery', saved })
                        setRecovery('')
                        setSaved(false)
                      })
                    }
                  >
                    Continue
                  </Button>
                </span>
              </div>
            )}
            {!account?.recoveryConfirmed && (
              <form
                className="sh-set-row sh-cloud-unlock"
                onSubmit={(e) => {
                  e.preventDefault()
                  // The 24 words (first four letters are enough), the 16 hex blocks from
                  // testing, or the service's own form. A typo is named before anything is sent.
                  const parsed = parseRecovery(unlock)
                  if ('error' in parsed) {
                    setUnlockError(parsed.error)
                    return
                  }
                  setUnlockError(null)
                  const key = parsed.key
                  actions.sensitive(
                    'recovery',
                    async () => {
                      try {
                        await ipc.unlock(key)
                      } finally {
                        setUnlock('')
                      }
                    },
                    false,
                  )
                }}
              >
                <label className="sh-cloud-field">
                  Existing recovery key
                  <input
                    className="sh-input"
                    type="password"
                    value={unlock}
                    aria-invalid={unlockError ? true : undefined}
                    aria-describedby={unlockError ? 'unlock-error' : undefined}
                    onChange={(e) => {
                      setUnlock(e.target.value)
                      setUnlockError(null)
                    }}
                    autoComplete="off"
                    spellCheck={false}
                  />
                </label>
                <Button
                  variant="secondary"
                  type="submit"
                  disabled={busy || !unlock}
                >
                  Unlock on this PC
                </Button>
                {unlockError ? (
                  <p id="unlock-error" className="sh-set-error" role="alert">
                    {unlockError}
                  </p>
                ) : null}
              </form>
            )}
          </SettingsSection>
          {actions.retry?.where === 'recovery' && (
            <ReauthNotice
              keyStays={!!recovery}
              automatic={!!actions.retry.run}
              onSignIn={signIn.open}
            />
          )}
          <p className="sh-set-note">
            A new PC asks for the recovery key once when you sign in. It is
            never a payment, and we never see it.
          </p>
        </>
      )}

      {signIn.shown && (
        <section className="sh-set-sec" aria-label="Sign in again">
          <AccountSettings account={account} />
        </section>
      )}
      <Feedback actions={actions} />
    </>
  )
}

/**
 * System › Developer options › the local test service: a development and test-build tool that builds meant
 * for people leave out (`__TEST_SERVICE__`). Synthetic saves only.
 */
export function CloudTestService() {
  const view = useQuery({
    queryKey: ['cloud', 'view'],
    queryFn: ipc.view,
    retry: false,
  })
  const actions = useCloudActions()
  return (
    <SettingRow
      title="Cloud test service"
      description={
        import.meta.env.DEV
          ? `Sign-in uses ${__CLOUD_ENDPOINT__ || 'no address'}, from VITE_CLOUD_ENDPOINT. Only development and test builds show this row.`
          : 'Only development and test builds show this row.'
      }
      extra={
        <>
          <TestService
            account={view.data?.account ?? null}
            connected={!!view.data?.account}
            busy={actions.action.isPending || !!view.data?.busy}
            send={actions.send}
          />
          <Feedback actions={actions} />
        </>
      }
    />
  )
}

/** The local loopback service: synthetic saves only, never production. */
function TestService({
  account,
  connected,
  busy,
  send,
}: {
  account: CloudAccount | null
  connected: boolean
  busy: boolean
  send: (value: CloudAction) => void
}) {
  const [endpoint, setEndpoint] = useState('http://127.0.0.1:8787')
  const [fixture, setFixture] = useState('fixture-alice')
  const [name, setName] = useState('My test PC')
  const [synthetic, setSynthetic] = useState(false)
  return (
    <details className="sh-set-more">
      <summary>
        {connected
          ? 'Reauthenticate local test connection'
          : 'Connect to local test service'}
      </summary>
      <p className="sh-set-note">
        Production sign-in requires owner configuration in Account & security.
        This local development service accepts synthetic saves only. Paddle
        Sandbox uses test payments, never live charges.
      </p>
      <form
        className="sh-cloud-form"
        onSubmit={(e) => {
          e.preventDefault()
          send({
            type: 'sign_in',
            endpoint,
            fixture,
            device_name: name,
            confirmed: synthetic,
          })
        }}
      >
        <label className="sh-cloud-field">
          Loopback service URL
          <input
            className="sh-input"
            value={endpoint}
            onChange={(e) => setEndpoint(e.target.value)}
            required
          />
        </label>
        <label className="sh-cloud-field">
          Fixture account
          <input
            className="sh-input"
            value={fixture}
            onChange={(e) => setFixture(e.target.value)}
            maxLength={48}
            required
          />
        </label>
        <label className="sh-cloud-field">
          Device name
          <input
            className="sh-input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={80}
            required
          />
        </label>
        <label className="sh-cloud-check">
          <input
            type="checkbox"
            checked={synthetic}
            onChange={(e) => setSynthetic(e.target.checked)}
          />
          I will use synthetic saves only. This is not production
          authentication.
        </label>
        <span className="sh-set-buttons">
          <Button
            variant="secondary"
            type="submit"
            disabled={busy || !synthetic}
          >
            Sign in to test service
          </Button>
          {account?.endpoint.startsWith('http://127.0.0.1:') && (
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() =>
                send({ type: 'fixture_entitlement', confirmed: true })
              }
            >
              Enable 24-hour mock entitlement
            </Button>
          )}
        </span>
      </form>
    </details>
  )
}

/** Account & security › who is signed in on this PC, with the plan, and Sign out. */
function AccountCard({ account }: { account: CloudAccount | null }) {
  const auth = useQuery({
    queryKey: ['auth'],
    queryFn: authIpc.state,
    retry: false,
  })
  const status = useQuery({
    queryKey: ['cloud', 'status'],
    queryFn: ipc.status,
    enabled: !!account,
    retry: false,
  })
  const devices = useQuery({
    queryKey: ['cloud', 'devices'],
    queryFn: ipc.devices,
    enabled: !!account,
    retry: false,
  })
  const actions = useCloudActions()
  if (!account) return null
  const email = auth.data?.email
  const methods = (auth.data?.methods ?? []).map((method) =>
    method === 'google' ? 'Google' : method,
  )
  const name = devices.data?.find((d) => d.id === account.deviceId)?.name
  const line = [
    methods.length ? `Signed in with ${methods.join(' and ')}` : 'Signed in',
    name ? `this PC is “${name}”` : '',
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <>
      <div className="sh-set-grp">
        <SettingRow
          icon={<span>{(email?.trim()[0] ?? '☁').toLocaleUpperCase()}</span>}
          title={
            <>
              {email ? maskEmail(email) : 'Cloud account'}{' '}
              {status.data ? (
                <Chip tone="ok">
                  {levelName(status.data.level, status.data.granted)}
                </Chip>
              ) : null}
            </>
          }
          description={`${line}. Signing out keeps your games, backups and settings.`}
        >
          <Button
            disabled={actions.action.isPending}
            onClick={() =>
              actions.ask({
                text: 'Sign out and remove this PC’s Cloud keys and queued transfers? Keep your recovery key first. Local save history is unchanged. Offline sign-out cannot revoke the server token until it expires.',
                label: 'Sign out of this PC',
                action: { type: 'sign_out', confirmed: true },
              })
            }
          >
            Sign out
          </Button>
        </SettingRow>
      </div>
      <ConfirmPanel
        actions={actions}
        busy={actions.action.isPending}
        onSignIn={openSensitiveSignIn}
      />
      <Feedback actions={actions} />
    </>
  )
}

/**
 * Account & security › Delete account: the switch says what is lost before the button works, and it asks
 * once more before running. The server refuses while a plan is still running.
 */
function DeleteAccount() {
  const navigate = useNavigate()
  const actions = useCloudActions()
  const [understood, setUnderstood] = useState(false)
  const busy = actions.action.isPending
  return (
    <section className="sh-set-sec" aria-labelledby="delete-account">
      <h2 className="sh-set-sec__label" id="delete-account">
        Delete account
      </h2>
      <div className="sh-set-grp sh-danger">
        <SettingRow
          title="Delete my account and Cloud data"
          description="Removes your account and everything in Cloud. Your games, saves and backups on this PC are not touched."
        />
        <SettingRow title="I understand my Cloud saves can’t be recovered">
          <Toggle
            label="I understand my Cloud saves can’t be recovered"
            checked={understood}
            onChange={setUnderstood}
          />
        </SettingRow>
        <SettingRow
          title="Cancel your plan first"
          description="Deleting is refused until a running plan has ended, so you are never billed for an account that is gone."
        >
          <RowActions>
            <Button
              variant="ghost"
              onClick={() =>
                void navigate({ to: '/settings', search: { page: 'plans' } })
              }
            >
              Plans &amp; billing
            </Button>
            <Button
              variant="danger"
              disabled={busy || !understood}
              onClick={() =>
                actions.ask({
                  text: 'Permanently delete this Cloud account and its encrypted saves? This cannot be undone. Local saves and snapshots remain intact.',
                  label: 'Delete account',
                  action: { type: 'delete_account', confirmed: true },
                })
              }
            >
              Delete account…
            </Button>
          </RowActions>
        </SettingRow>
      </div>
      <ConfirmPanel
        actions={actions}
        busy={busy}
        onSignIn={openSensitiveSignIn}
      />
      <Feedback actions={actions} />
    </section>
  )
}

/** Settings › Account & security: the account card, security, deleting; or sign-in when signed out. */
export function AccountPage() {
  const view = useQuery({
    queryKey: ['cloud', 'view'],
    queryFn: ipc.view,
    retry: false,
    refetchInterval: 3000,
  })
  const account = view.data?.account ?? null
  return (
    <>
      <AccountCard account={account} />
      <AccountSettings account={account} />
      {account ? <DeleteAccount /> : null}
    </>
  )
}

/** G8: the key as 24 numbered words in a 6×4 grid (the raw form if it is not a key). */
function RecoveryWords({ value }: { value: string }) {
  const words = recoveryWords(value)
  if (!words)
    return (
      <p className="sh-cloud-key__raw" aria-label="Private recovery key">
        {value}
      </p>
    )
  return (
    <ol className="sh-kw" aria-label="Private recovery key">
      {words.map((word, index) => (
        <li key={index}>
          <b>{index + 1}</b>
          {word}
        </li>
      ))}
    </ol>
  )
}

function openSensitiveSignIn() {
  const panel = document.getElementById(SENSITIVE_SIGN_IN_ID)
  if (panel instanceof HTMLDetailsElement) panel.open = true
  panel?.scrollIntoView?.({ block: 'center' })
}
// Shown next to a sensitive action refused because the last sign-in is older
// than 5 minutes. The recovery key on screen is kept, never regenerated.
function ReauthNotice({
  keyStays = false,
  automatic,
  onSignIn,
}: {
  keyStays?: boolean
  automatic: boolean
  onSignIn: () => void
}) {
  return (
    <div className="sh-alert sh-alert--warning" role="alert">
      <span>
        For your security, sign in again to finish.
        {keyStays ? ' Your key stays the same.' : ''}
        {automatic
          ? ' This finishes on its own after you sign in.'
          : ' Then enter your recovery key again.'}
      </span>
      <span className="sh-alert__actions">
        <Button variant="secondary" onClick={onSignIn}>
          Sign in again
        </Button>
      </span>
    </div>
  )
}
