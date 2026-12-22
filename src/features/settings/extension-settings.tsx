import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Button } from '@/components/feedback/button'
import {
  extensionIpc,
  type ExtensionPermission,
  type ExtensionView,
} from '@/lib/extension-ipc'
import { PackageFile } from './package-file'
import {
  Chip,
  RowActions,
  SettingRow,
  SettingsSection,
  Toggle,
} from './settings-controls'

const key = ['extensions'] as const
/** Each permission as a short chip beside the extension. */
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
  source_observations: 'Add games, under its own source',
  metadata_patches: 'Suggest game details (your edits stay protected)',
  achievement_evidence: 'Provide local achievement evidence',
  selected_game: 'Read which game is selected, for games it works with',
  storage: 'Keep its own settings (never passwords)',
  events: 'Be told about approved app events',
  context_actions: 'Offer actions in the menus of games it works with',
}

/** Settings › Extensions (Developer options): install from a file, then permissions, Update and Remove. */
export function ExtensionSettings() {
  const client = useQueryClient()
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
  const items = list.data ?? []
  return (
    <>
      <p className="sh-set-note">
        Local WebAssembly packages only: no network, files, passwords, database
        or other programs. What an extension added to your library stays if you
        remove it.
      </p>
      <SettingsSection title="Install" plain>
        <PackageFile
          extension=".shadowext"
          help="Up to 512 KB. ZIP, JavaScript and .exe packages aren’t supported. It is installed turned off: you see what it asks for, and choose, before it runs."
          pick={extensionIpc.pickPackage}
          install={(path) => extensionIpc.install(path, null)}
          onInstalled={() => {
            setNotice(
              'Installed, and turned off. Review what it asks for below to turn it on.',
            )
            void refresh()
          }}
        />
        {notice ? (
          <p className="sh-set-note" role="status">
            {notice}
          </p>
        ) : null}
      </SettingsSection>
      <SettingsSection
        title={items.length ? `Installed · ${items.length}` : 'Installed'}
      >
        {list.isPending ? (
          <SettingRow title="Loading installed extensions…" />
        ) : list.isError ? (
          <SettingRow
            title="Extensions could not be read"
            description="Your library and everything built in still work."
          >
            <Button onClick={() => void list.refetch()}>Retry</Button>
          </SettingRow>
        ) : items.length === 0 ? (
          <SettingRow
            title="No extensions yet"
            description="Installed extensions show here with their permissions, Update and Remove."
          />
        ) : (
          items.map((item) => (
            <ExtensionRow
              key={`${item.id}-${item.generation}`}
              item={item}
              refresh={refresh}
            />
          ))
        )}
      </SettingsSection>
    </>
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
  const [open, setOpen] = useState<'permissions' | 'remove' | null>(null)
  const [message, setMessage] = useState('')
  const action = useMutation({
    mutationFn: async (
      operation: 'save' | 'enable' | 'disable' | 'remove' | 'cancel' | 'update',
    ) => {
      if (operation === 'remove') return extensionIpc.remove(item.id)
      if (operation === 'cancel') return extensionIpc.cancel(item.id)
      if (operation === 'update') {
        const path = await extensionIpc.pickPackage()
        return path ? extensionIpc.install(path, item.id) : null
      }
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
    onSuccess: async (result, operation) => {
      setMessage(
        operation === 'cancel'
          ? 'Asked it to stop.'
          : operation === 'enable'
            ? 'Turned on. Restart SHADOW HUB to use what it adds.'
            : operation === 'update'
              ? result === null
                ? ''
                : 'Updated, and turned off until you review its permissions.'
              : 'Saved.',
      )
      setConfirmed(false)
      await refresh()
    },
  })
  const manifest = item.manifest
  const name = manifest?.name ?? item.id
  const missing =
    manifest?.permissions.some((permission) => !grants.includes(permission)) ??
    true
  const newGrant = grants.some(
    (permission) => !item.grants.includes(permission),
  )
  const busy = action.isPending
  return (
    <SettingRow
      title={<h3 className="sh-ext__name">{name}</h3>}
      description={
        manifest ? (
          <>
            {manifest.description}
            <span className="sh-ext__meta">
              Version {manifest.version} by {manifest.author} · {item.status}
            </span>
            {manifest.permissions.length ? (
              <ul className="sh-ext__chips" aria-label="Permissions">
                {manifest.permissions.map((permission) => (
                  <li key={permission}>
                    <Chip
                      tone={item.grants.includes(permission) ? 'ok' : 'warn'}
                    >
                      {permissionChips[permission]}
                    </Chip>
                  </li>
                ))}
              </ul>
            ) : null}
          </>
        ) : (
          <span className="sh-set-error" role="alert">
            This extension’s description can’t be read, so it can’t run. Update
            it from a good file, or remove it.
          </span>
        )
      }
      extra={
        <>
          {item.errorCode ? (
            <p className="sh-set-error" role="status">
              {item.errorCode}. Review its permissions, or install a good file
              again. One that was stopped has to be turned on again by you.
            </p>
          ) : null}
          {open === 'permissions' && manifest ? (
            <div className="sh-set-form">
              {manifest.permissions.map((permission) => (
                <div className="sh-ext__ask" key={permission}>
                  <span>{permissionLabels[permission]}</span>
                  <Toggle
                    label={permissionLabels[permission]}
                    checked={grants.includes(permission)}
                    disabled={busy}
                    onChange={(on) => {
                      setConfirmed(false)
                      setGrants(
                        on
                          ? [...grants, permission]
                          : grants.filter((p) => p !== permission),
                      )
                    }}
                  />
                </div>
              ))}
              {Object.entries(manifest.configuration).map(([id, label]) => (
                <label className="sh-field" key={id}>
                  <span>{label}</span>
                  <input
                    className="sh-input"
                    value={settings[id] ?? ''}
                    maxLength={1024}
                    autoComplete="off"
                    disabled={busy}
                    onChange={(event) =>
                      setSettings({ ...settings, [id]: event.target.value })
                    }
                  />
                </label>
              ))}
              {Object.keys(manifest.configuration).length ? (
                <p className="sh-set-note">
                  Never enter passwords or API keys: these settings are part of
                  library exports.
                </p>
              ) : null}
              <div className="sh-ext__ask">
                <span>I approve these permissions for this extension.</span>
                <Toggle
                  label="I approve these permissions for this extension."
                  checked={confirmed}
                  disabled={busy}
                  onChange={setConfirmed}
                />
              </div>
              <div className="sh-set-form__foot">
                <Button
                  variant="primary"
                  disabled={busy || missing || (newGrant && !confirmed)}
                  onClick={() => action.mutate('enable')}
                >
                  Save and turn on
                </Button>
                <Button
                  disabled={busy || (newGrant && !confirmed)}
                  onClick={() => action.mutate('save')}
                >
                  Save, keep off
                </Button>
              </div>
            </div>
          ) : null}
          {open === 'remove' ? (
            <div
              className="sh-set-form"
              role="group"
              aria-label="Confirm extension removal"
            >
              <p className="sh-set-note">
                Remove {name}? Its permissions and settings are deleted. What it
                added to your library stays.
              </p>
              <div className="sh-set-form__foot">
                <Button
                  variant="danger"
                  disabled={busy}
                  onClick={() => action.mutate('remove')}
                >
                  Remove it
                </Button>
                <Button variant="ghost" onClick={() => setOpen(null)}>
                  Keep it
                </Button>
              </div>
            </div>
          ) : null}
          {action.isError ? (
            <p className="sh-set-error" role="alert">
              {String(action.error)}. Nothing was allowed; check it and try
              again.
            </p>
          ) : null}
          {message ? (
            <p className="sh-set-note" role="status">
              {message}
            </p>
          ) : null}
        </>
      }
    >
      <RowActions>
        <Chip tone={item.enabled ? 'ok' : undefined}>
          {item.enabled ? 'On' : 'Off'}
        </Chip>
        {manifest ? (
          <Button
            aria-expanded={open === 'permissions'}
            onClick={() =>
              setOpen(open === 'permissions' ? null : 'permissions')
            }
          >
            Permissions
          </Button>
        ) : null}
        {item.enabled ? (
          <>
            <Button disabled={busy} onClick={() => action.mutate('disable')}>
              Turn off
            </Button>
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() => action.mutate('cancel')}
            >
              Stop what it’s doing
            </Button>
          </>
        ) : null}
        <Button
          variant="ghost"
          disabled={busy}
          onClick={() => action.mutate('update')}
        >
          Update…
        </Button>
        <Button
          variant="ghost"
          disabled={busy}
          onClick={() => setOpen('remove')}
        >
          Remove…
        </Button>
      </RowActions>
    </SettingRow>
  )
}
