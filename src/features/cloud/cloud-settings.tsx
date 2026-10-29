import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  cloudIpc as ipc,
  cloudError,
  needsReauthentication,
  pollUnlessSessionEnded,
  REAUTHENTICATED_EVENT,
  SENSITIVE_SIGN_IN_ID,
  type CloudAction,
} from '@/lib/cloud-ipc'
import { CloudSaves } from './cloud-saves'
import { LibrarySync } from './library-sync'
import { CloudBilling } from './cloud-billing'
import { AccountSettings } from './account-settings'
import { historyText, levelName } from '@/lib/billing-ipc'
const size = (n: number) =>
  `${(n / 1024 / 1024).toLocaleString(undefined, { maximumFractionDigits: 1 })} MiB`

export function CloudSettings() {
  const client = useQueryClient()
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
  const [endpoint, setEndpoint] = useState('http://127.0.0.1:8787')
  const [fixture, setFixture] = useState('fixture-alice')
  const [name, setName] = useState('My test PC')
  const [synthetic, setSynthetic] = useState(false)
  const [recovery, setRecovery] = useState('')
  const [unlock, setUnlock] = useState('')
  const [saved, setSaved] = useState(false)
  const [confirm, setConfirm] = useState<{
    text: string
    action: CloudAction
  } | null>(null)
  const [notice, setNotice] = useState('')
  const refresh = () => client.invalidateQueries({ queryKey: ['cloud'] })
  const action = useMutation({
    mutationFn: async (operation: () => Promise<void>) => operation(),
    onSuccess: async () => {
      setNotice('Cloud settings updated.')
      setConfirm(null)
      await refresh()
    },
    onError: () => setNotice(''),
  })
  const send = (value: CloudAction) => action.mutate(() => ipc.action(value))
  // A sensitive action refused for an old sign-in is remembered (where it was
  // and, unless it carried a typed key, how to run it again) and finishes once
  // after the Account view signals a fresh sign-in.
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
  const busy = action.isPending || !!view.data?.busy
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
  return (
    <>
      <AccountSettings account={account} />
      <section
        className="settings-panel"
        aria-labelledby="cloud-settings-title"
      >
        <div className="settings-panel-heading">
          <div>
            <p className="eyebrow">Optional online storage</p>
            <h2 id="cloud-settings-title">SHADOW HUB Cloud</h2>
          </div>
          <span className="configuration-state">
            {connected ? 'Account connected' : 'Not enabled'}
          </span>
        </div>
        <p>
          Local backup is free. Only optional encrypted Cloud storage and
          synchronization are paid.
        </p>
        <p className="field-help">
          Production sign-in requires owner configuration in the Account
          section. The separate local development service below accepts
          synthetic saves only. Paddle Sandbox uses test payments, never live
          charges.
        </p>
        {view.isPending && <p role="status">Loading local Cloud settings…</p>}
        {view.error && <p role="alert">{cloudError(view.error)}</p>}
        <details>
          <summary>About Cloud and recovery</summary>
          <p>
            Save bytes and manifests are encrypted on this PC. The server can
            see opaque IDs, device names, sizes, times and subscription state,
            not plaintext saves. Losing every unlocked device and your recovery
            key makes encrypted saves unrecoverable.
          </p>
          <p>
            After subscription expiry, uploads and automatic synchronization
            stop. The default 30-day grace period allows recovery. Cloud data is
            deleted after grace. Your local snapshots are never deleted by Cloud
            retention.
          </p>
        </details>
        <details>
          <summary>
            {connected
              ? 'Reauthenticate local test connection'
              : 'Connect to local test service'}
          </summary>
          <form
            className="settings-form"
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
            <label>
              Loopback service URL
              <input
                value={endpoint}
                onChange={(e) => setEndpoint(e.target.value)}
                required
              />
            </label>
            <label>
              Fixture account
              <input
                value={fixture}
                onChange={(e) => setFixture(e.target.value)}
                maxLength={48}
                required
              />
            </label>
            <label>
              Device name
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={80}
                required
              />
            </label>
            <label>
              <input
                type="checkbox"
                checked={synthetic}
                onChange={(e) => setSynthetic(e.target.checked)}
              />
              I will use synthetic saves only. This is not production
              authentication.
            </label>
            <button className="settings-button" disabled={busy || !synthetic}>
              Sign in to test service
            </button>
          </form>
        </details>
        {connected && (
          <>
            {status.error && <p role="alert">{cloudError(status.error)}</p>}
            <CloudBilling key={account?.accountId} />
            {status.data && (
              <div>
                <p>
                  Plan: {levelName(level)}. Entitlement:{' '}
                  {grace ? 'Download-only grace' : status.data.entitlement}.
                  Cloud storage: {size(status.data.used_bytes)} /{' '}
                  {size(status.data.quota_bytes)}.
                  {paid &&
                    ` PCs syncing: ${status.data.devices_in_use ?? 0} / ${status.data.device_limit ?? 0}. ${historyText(days)}.`}
                </p>
                {overLimit && (
                  <p role="status">
                    Uploads are paused: this account is above its plan's storage
                    or PC limit. Nothing was deleted; downloads and restores
                    still work. Free up Cloud space, revoke a PC under Devices,
                    or upgrade to Cloud Plus.
                  </p>
                )}
                {paid && (status.data.history_protect_before ?? 0) > 0 && (
                  <>
                    <p>
                      Cloud history from before your plan change is kept and can
                      still be restored.
                    </p>
                    <button
                      className="settings-button secondary"
                      disabled={busy}
                      onClick={() =>
                        setConfirm({
                          text: `Remove Cloud versions older than your plan's ${historyText(days)} now? The newest version of each save and preserved conflict versions are kept. Local history is unchanged.`,
                          action: { type: 'trim_history', confirmed: true },
                        })
                      }
                    >
                      Trim Cloud history to my plan
                    </button>
                  </>
                )}
                {grace && (
                  <p>
                    Recovery deadline:{' '}
                    {new Date(
                      status.data.period_end +
                        status.data.grace_days * 86400000,
                    ).toLocaleString()}
                    . Recover any needed saves before deletion.
                  </p>
                )}
              </div>
            )}
            {account?.endpoint.startsWith('http://127.0.0.1:') && (
              <button
                className="settings-button secondary"
                disabled={busy}
                onClick={() =>
                  send({ type: 'fixture_entitlement', confirmed: true })
                }
              >
                Enable 24-hour mock entitlement
              </button>
            )}
            <h3>Encryption and recovery</h3>
            <p>
              {account?.recoveryConfirmed
                ? 'Recovery confirmed on this PC.'
                : 'Recovery setup is required before Cloud transfers.'}
            </p>
            {!account?.recoveryConfirmed && (
              <>
                <button
                  className="settings-button"
                  disabled={busy}
                  onClick={() =>
                    sensitive('recovery', async () => {
                      setRecovery(await ipc.setupRecovery())
                      setSaved(false)
                    })
                  }
                >
                  Create or resume recovery setup
                </button>
                {recovery && (
                  <div className="settings-form">
                    <label>
                      Private recovery key
                      <textarea
                        readOnly
                        value={recovery}
                        spellCheck={false}
                        autoComplete="off"
                      />
                    </label>
                    <p>
                      Save this somewhere private outside SHADOW HUB. Do not
                      send it to support or paste it into chats. It is hidden
                      after confirmation.
                    </p>
                    <label>
                      <input
                        type="checkbox"
                        checked={saved}
                        onChange={(e) => setSaved(e.target.checked)}
                      />
                      I saved this recovery key securely.
                    </label>
                    <button
                      className="settings-button"
                      disabled={busy || !saved}
                      onClick={() =>
                        sensitive('recovery', async () => {
                          await ipc.action({ type: 'confirm_recovery', saved })
                          setRecovery('')
                          setSaved(false)
                        })
                      }
                    >
                      Confirm recovery backup
                    </button>
                  </div>
                )}
                <form
                  className="settings-form"
                  onSubmit={(e) => {
                    e.preventDefault()
                    const key = unlock
                    sensitive(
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
                  <label>
                    Existing recovery key
                    <input
                      type="password"
                      value={unlock}
                      onChange={(e) => setUnlock(e.target.value)}
                      autoComplete="off"
                      spellCheck={false}
                    />
                  </label>
                  <button
                    className="settings-button secondary"
                    disabled={busy || !unlock}
                  >
                    Unlock on this PC
                  </button>
                </form>
                {retry?.where === 'recovery' && (
                  <ReauthNotice keyStays={!!recovery} automatic={!!retry.run} />
                )}
              </>
            )}
            <h3>Devices</h3>
            {devices.error && <p role="alert">{cloudError(devices.error)}</p>}
            {devices.data?.map((device) => (
              <div className="association-row" key={device.id}>
                <span>
                  {device.name}
                  {device.id === account?.deviceId ? ' · This PC' : ''} ·{' '}
                  {device.revoked
                    ? 'Revoked'
                    : `Last authenticated ${new Date(device.last_seen).toLocaleString()}`}
                </span>
                <button
                  className="settings-button secondary"
                  disabled={busy || !!device.revoked}
                  onClick={() =>
                    setConfirm({
                      text: `Revoke ${device.name}? It will lose Cloud access. Local saves on that PC remain intact.`,
                      action: {
                        type: 'revoke_device',
                        device: device.id,
                        confirmed: true,
                      },
                    })
                  }
                >
                  Revoke device
                </button>
              </div>
            ))}
            <details>
              <summary>Retention and account controls</summary>
              <div className="settings-form">
                <button
                  className="settings-button secondary"
                  disabled={busy}
                  onClick={() =>
                    setConfirm({
                      text: 'Sign out and remove this PC’s Cloud keys and queued transfers? Keep your recovery key first. Local save history is unchanged. Offline sign-out cannot revoke the server token until it expires.',
                      action: { type: 'sign_out', confirmed: true },
                    })
                  }
                >
                  Sign out
                </button>
                <button
                  className="settings-button secondary"
                  disabled={busy}
                  onClick={() =>
                    setConfirm({
                      text: 'Permanently delete this Cloud account’s encrypted saves? This cannot be undone. Local saves and snapshots remain intact. First cancel any Paddle subscription in Manage subscription. Deletion is blocked until cancellation actually takes effect; deleting data does not silently cancel billing.',
                      action: { type: 'delete_account', confirmed: true },
                    })
                  }
                >
                  Delete Cloud account data
                </button>
              </div>
            </details>
          </>
        )}
        {confirm && (
          <fieldset className="settings-form">
            <legend>Confirm Cloud action</legend>
            <p>{confirm.text}</p>
            <div className="settings-actions">
              <button
                className="settings-button"
                disabled={busy}
                onClick={() =>
                  sensitive('confirm', () => ipc.action(confirm.action))
                }
              >
                Confirm action
              </button>
              <button
                className="settings-button secondary"
                onClick={() => setConfirm(null)}
              >
                Cancel
              </button>
            </div>
            {retry?.where === 'confirm' && <ReauthNotice automatic />}
          </fieldset>
        )}
        {action.isPending && <p role="status">Updating Cloud settings…</p>}
        {action.error && !retry && (
          <p role="alert">{cloudError(action.error)}</p>
        )}
        {notice && <p role="status">{notice}</p>}
        {connected && account?.recoveryConfirmed && <CloudSaves />}
        {connected && account?.recoveryConfirmed && (
          <LibrarySync paid={paid} grace={grace} />
        )}
      </section>
    </>
  )
}

function openSensitiveSignIn() {
  const panel = document.getElementById(SENSITIVE_SIGN_IN_ID)
  if (panel instanceof HTMLDetailsElement) panel.open = true
  panel?.scrollIntoView({ block: 'center' })
}
// Shown next to a sensitive action refused because the last sign-in is older
// than 5 minutes. The recovery key on screen is kept, never regenerated.
function ReauthNotice({
  keyStays = false,
  automatic,
}: {
  keyStays?: boolean
  automatic: boolean
}) {
  return (
    <div className="settings-form" role="alert">
      <p>
        For your security, sign in again to finish.
        {keyStays ? ' Your key stays the same.' : ''}
        {automatic
          ? ' This finishes on its own after you sign in.'
          : ' Then enter your recovery key again.'}
      </p>
      <button
        type="button"
        className="settings-button secondary"
        onClick={openSensitiveSignIn}
      >
        Sign in again
      </button>
    </div>
  )
}
