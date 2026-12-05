import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  extensionIpc,
  type ExtensionPermission,
  type ExtensionView,
} from '@/lib/extension-ipc'
import './settings-tools.css'

const key = ['extensions'] as const
/** H4: each permission as a short chip beside the extension. */
const permissionChips: Record<ExtensionPermission, string> = {
  source_observations: 'Adds games',
  metadata_patches: 'Suggests metadata',
  achievement_evidence: 'Achievement evidence',
  selected_game: 'Reads selected game',
  storage: 'Own settings',
  events: 'App events',
  context_actions: 'Menu actions',
}
const permissionLabels: Record<ExtensionPermission, string> = {
  source_observations: 'Provide library observations in its own source',
  metadata_patches: 'Suggest metadata (your edits stay protected)',
  achievement_evidence: 'Provide local achievement evidence',
  selected_game: 'Read selected or explicitly compatible game identity',
  storage: 'Read/write its own non-secret settings',
  events: 'Receive approved application events',
  context_actions: 'Offer sandboxed actions in compatible game menus',
}
export function ExtensionSettings() {
  const client = useQueryClient()
  const [path, setPath] = useState('')
  const [replaceId, setReplaceId] = useState('')
  const [notice, setNotice] = useState('')
  const list = useQuery({
    queryKey: key,
    queryFn: extensionIpc.list,
    retry: false,
    refetchInterval: 5000,
  })
  const refresh = async () => {
    await client.invalidateQueries({ queryKey: key })
    await client.invalidateQueries({ queryKey: ['sources'] })
  }
  const install = useMutation({
    mutationFn: () => extensionIpc.install(path.trim(), replaceId || null),
    onSuccess: async () => {
      setNotice(
        'Package validated and installed disabled. Review permissions, then restart after enabling to discover its providers.',
      )
      setPath('')
      await refresh()
    },
  })
  return (
    <section
      className="settings-tools extension-settings"
      aria-labelledby="extensions-title"
    >
      <h2 id="extensions-title" className="sr-only">
        Extensions
      </h2>
      <p className="settings-tools__lead">
        Add small features made by others. Each one only gets the permissions
        you allow. Local WebAssembly packages only: no network, file,
        credential, SQL or process access. Imported library data stays when an
        extension is removed.
      </p>
      <form
        className="settings-form"
        onSubmit={(e) => {
          e.preventDefault()
          setNotice('')
          install.mutate()
        }}
      >
        <label htmlFor="extension-package">Local .shadowext package path</label>
        <input
          id="extension-package"
          required
          maxLength={32767}
          value={path}
          onChange={(e) => setPath(e.target.value)}
          aria-describedby="extension-package-help"
        />
        <p id="extension-package-help" className="field-help">
          Use an absolute Windows path. Maximum 512 KiB. ZIP, JavaScript and
          native executable packages are not supported.
        </p>
        <label htmlFor="extension-replace">Installation action</label>
        <select
          id="extension-replace"
          value={replaceId}
          onChange={(e) => setReplaceId(e.target.value)}
        >
          <option value="">Install new extension</option>
          {list.data?.map((item) => (
            <option key={item.id} value={item.id}>
              Update {item.manifest?.name ?? item.id}
            </option>
          ))}
        </select>
        {replaceId && (
          <p className="field-help">
            Updating disables the extension and resets its permissions and
            settings. Its ID must match.
          </p>
        )}
        <button
          className="primary-button"
          disabled={install.isPending || !path.trim()}
        >
          {install.isPending
            ? 'Validating…'
            : replaceId
              ? 'Update package'
              : 'Install package'}
        </button>
        {install.isError && (
          <p role="alert" className="form-error">
            Installation failed: {String(install.error)}. Check the package and
            try again.
          </p>
        )}
        {notice && <p role="status">{notice}</p>}
      </form>
      {list.isPending && <p role="status">Loading installed extensions…</p>}
      {list.isError && (
        <p role="alert" className="form-error">
          Extensions could not be read. The library and built-in providers
          remain available.{' '}
          <button onClick={() => void list.refetch()}>Retry</button>
        </p>
      )}
      {list.data?.length === 0 && (
        <p>
          No extensions installed. Install a trusted local package to get
          started.
        </p>
      )}
      {list.data?.length ? (
        <h3 className="settings-tools__label">
          Installed · {list.data.length}
        </h3>
      ) : null}
      <div className="extension-list">
        {list.data?.map((item) => (
          <ExtensionRow
            key={`${item.id}-${item.generation}`}
            item={item}
            refresh={refresh}
          />
        ))}
      </div>
    </section>
  )
}
function ExtensionRow({
  item,
  refresh,
}: {
  item: ExtensionView
  refresh: () => Promise<void>
}) {
  const [grants, setGrants] = useState(item.grants)
  const [settings, setSettings] = useState(item.settings)
  const [confirmed, setConfirmed] = useState(false)
  const [removing, setRemoving] = useState(false)
  const [message, setMessage] = useState('')
  const action = useMutation({
    mutationFn: (
      operation: 'save' | 'enable' | 'disable' | 'remove' | 'cancel',
    ) => {
      if (operation === 'remove') return extensionIpc.remove(item.id)
      if (operation === 'cancel') return extensionIpc.cancel(item.id)
      if (operation === 'disable')
        return extensionIpc.configure(item.id, [], item.settings, false, false)
      return extensionIpc.configure(
        item.id,
        grants,
        settings,
        operation === 'enable',
        confirmed,
      )
    },
    onSuccess: async (_, operation) => {
      setMessage(
        operation === 'cancel'
          ? 'Cancellation requested.'
          : 'Extension configuration saved.',
      )
      setConfirmed(false)
      await refresh()
    },
  })
  const manifest = item.manifest
  const missing =
    manifest?.permissions.some((permission) => !grants.includes(permission)) ??
    true
  const newGrant = grants.some(
    (permission) => !item.grants.includes(permission),
  )
  return (
    <article className="extension-row" aria-label={manifest?.name ?? item.id}>
      <div className="extension-row__head">
        <h3>{manifest?.name ?? item.id}</h3>
        <span className={`ext-state ${item.enabled ? 'ext-state--on' : ''}`}>
          {item.enabled ? 'On' : 'Off'}
        </span>
      </div>
      <p>
        {item.enabled ? 'Enabled' : 'Disabled'} · {item.status}
      </p>
      {manifest ? (
        <>
          <p>{manifest.description}</p>
          {manifest.permissions.length ? (
            <ul className="ext-chips" aria-label="Permissions">
              {manifest.permissions.map((permission) => (
                <li
                  key={permission}
                  className={
                    item.grants.includes(permission)
                      ? 'ext-chip'
                      : 'ext-chip ext-chip--ask'
                  }
                >
                  {permissionChips[permission]}
                </li>
              ))}
            </ul>
          ) : null}
          <p className="field-help">
            Version {manifest.version} by {manifest.author}. API{' '}
            {manifest.apiVersion} / {manifest.runtime}.
          </p>
          <p className="field-help">
            Capabilities: {manifest.capabilities.join(', ')}. New or updated
            providers require a restart.
          </p>
          <details>
            <summary>Permissions and non-secret settings</summary>
            <fieldset
              className="appearance-fieldset"
              disabled={action.isPending}
            >
              <legend>Requested permissions</legend>
              {manifest.permissions.map((permission) => (
                <label className="setting-toggle" key={permission}>
                  <input
                    type="checkbox"
                    checked={grants.includes(permission)}
                    onChange={(e) => {
                      setConfirmed(false)
                      setGrants(
                        e.target.checked
                          ? [...grants, permission]
                          : grants.filter((p) => p !== permission),
                      )
                    }}
                  />
                  <span>
                    {permissionLabels[permission]} (
                    {item.grants.includes(permission)
                      ? 'granted'
                      : 'not granted'}
                    )
                  </span>
                </label>
              ))}
              {Object.entries(manifest.configuration).map(([name, label]) => (
                <label className="settings-form" key={name}>
                  {label}
                  <input
                    value={settings[name] ?? ''}
                    maxLength={1024}
                    autoComplete="off"
                    onChange={(e) =>
                      setSettings({ ...settings, [name]: e.target.value })
                    }
                  />
                </label>
              ))}
              <p className="field-help">
                Never enter passwords or API keys. These settings are included
                in library exports.
              </p>
              <label className="setting-toggle">
                <input
                  type="checkbox"
                  checked={confirmed}
                  onChange={(e) => setConfirmed(e.target.checked)}
                />
                I approve these permissions for this extension.
              </label>
              <div className="form-actions">
                <button
                  disabled={newGrant && !confirmed}
                  onClick={() => action.mutate('save')}
                >
                  Save disabled
                </button>
                <button
                  disabled={missing || (newGrant && !confirmed)}
                  onClick={() => action.mutate('enable')}
                >
                  Save and enable
                </button>
              </div>
            </fieldset>
          </details>
        </>
      ) : (
        <p role="alert" className="form-error">
          Invalid manifest. This extension cannot execute. Remove it or update
          from a compatible package.
        </p>
      )}
      {item.errorCode && (
        <p role="status" className="form-error">
          {item.errorCode}. Review permissions or reinstall a valid package.
          Quarantined extensions require explicit re-enabling.
        </p>
      )}
      <div className="form-actions">
        <button
          disabled={action.isPending}
          onClick={() => action.mutate('disable')}
        >
          Disable and revoke
        </button>
        <button
          disabled={action.isPending}
          onClick={() => action.mutate('cancel')}
        >
          Cancel execution
        </button>
        <button disabled={action.isPending} onClick={() => setRemoving(true)}>
          Remove extension
        </button>
      </div>
      {removing && (
        <div
          className="confirmation-panel"
          role="group"
          aria-label="Confirm extension removal"
        >
          <p>
            Remove {manifest?.name ?? item.id}? Its permission grants and
            settings will be deleted. Imported library data and inert cached
            package files remain.
          </p>
          <button
            disabled={action.isPending}
            onClick={() => action.mutate('remove')}
          >
            Confirm removal
          </button>
          <button onClick={() => setRemoving(false)}>Keep extension</button>
        </div>
      )}
      {action.isPending && <p role="status">Applying extension change…</p>}
      {action.isError && (
        <p role="alert" className="form-error">
          {String(action.error)}. No grant was assumed; review and retry.
        </p>
      )}
      {message && <p role="status">{message}</p>}
    </article>
  )
}
