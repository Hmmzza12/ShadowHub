import { type FormEvent, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { steamSettingsIpc } from '@/lib/ipc'
import { SourceControls } from './source-controls'
import { DiagnosticLogPanel } from './diagnostic-log-panel'
import { RecoveryPanel } from './recovery-panel'
import { MetadataSettings } from './metadata-settings'
import { AppearanceSettings } from '@/features/appearance/appearance-settings'
import { EmulationSettings } from './emulation-settings'
import { ExtensionSettings } from './extension-settings'
import { LocalAchievements } from '@/features/library/local-achievements'
import { SaveManagement } from '@/features/saves/save-management'
import { RestoreWholePc } from '@/features/saves/restore-whole-pc'
import { CloudSettings } from '@/features/cloud/cloud-settings'

const SETTINGS_QUERY_KEY = ['settings', 'steam'] as const

export function SettingsPage() {
  const queryClient = useQueryClient()
  const [steamIdDraft, setSteamIdDraft] = useState<string | null>(null)
  const [apiKey, setApiKey] = useState('')
  const [confirmingRemoval, setConfirmingRemoval] = useState(false)
  const status = useQuery({
    queryKey: SETTINGS_QUERY_KEY,
    queryFn: steamSettingsIpc.status,
    retry: false,
  })
  const save = useMutation({
    mutationFn: () => steamSettingsIpc.save(steamId, apiKey),
    onSuccess: (next) => {
      setSteamIdDraft(next.steamId)
      setApiKey('')
      queryClient.setQueryData(SETTINGS_QUERY_KEY, next)
      void queryClient.invalidateQueries({ queryKey: ['sources'] })
    },
  })
  const remove = useMutation({
    mutationFn: steamSettingsIpc.remove,
    onSuccess: (next) => {
      setSteamIdDraft(null)
      setApiKey('')
      setConfirmingRemoval(false)
      queryClient.setQueryData(SETTINGS_QUERY_KEY, next)
      void queryClient.invalidateQueries({ queryKey: ['sources'] })
    },
  })

  function submit(event: FormEvent) {
    event.preventDefault()
    save.reset()
    save.mutate()
  }

  const configured = status.data?.state === 'configured'
  const steamId = steamIdDraft ?? status.data?.steamId ?? ''

  return (
    <section className="settings-view" aria-labelledby="settings-title">
      <header className="settings-header">
        <h1 id="settings-title">Settings</h1>
        <p>
          Connect machine-local sources without placing secrets in the library
          database.
        </p>
      </header>

      <AppearanceSettings />
      <SaveManagement />
      <RestoreWholePc />
      <CloudSettings />
      <ExtensionSettings />
      <LocalAchievements />

      <section
        className="settings-panel"
        aria-labelledby="steam-settings-title"
      >
        <div className="settings-panel-heading">
          <div>
            <p className="eyebrow">Library source</p>
            <h2 id="steam-settings-title">Steam</h2>
          </div>
          {status.data ? (
            <span className={`configuration-state ${status.data.state}`}>
              {status.data.state === 'configured'
                ? 'Configured'
                : status.data.state === 'unavailable'
                  ? 'Unavailable'
                  : 'Not configured'}
            </span>
          ) : null}
        </div>

        {status.isPending ? (
          <p role="status">Checking Credential Manager…</p>
        ) : null}
        {status.isError ? (
          <p className="form-error" role="alert">
            Steam settings could not be read.
          </p>
        ) : null}
        {status.data?.state === 'unavailable' ? (
          <p className="form-error" role="alert">
            {status.data.message}
          </p>
        ) : null}

        <form className="settings-form" onSubmit={submit}>
          <label htmlFor="steam-id">SteamID</label>
          <input
            id="steam-id"
            inputMode="numeric"
            pattern="[0-9]{17}"
            required
            value={steamId}
            onChange={(event) => setSteamIdDraft(event.target.value)}
            aria-describedby="steam-id-help"
          />
          <p className="field-help" id="steam-id-help">
            The 17-digit SteamID for this dataset. Remove the saved credentials
            before switching accounts.
          </p>

          <label htmlFor="steam-api-key">Steam Web API key</label>
          <input
            id="steam-api-key"
            type="password"
            autoComplete="off"
            required
            value={apiKey}
            onChange={(event) => setApiKey(event.target.value)}
            aria-describedby="steam-api-key-help"
          />
          <p className="field-help" id="steam-api-key-help">
            Stored only in Windows Credential Manager. The saved key is never
            displayed again.
          </p>

          {save.isError ? (
            <p className="form-error" role="alert">
              {errorMessage(save.error, 'Steam settings could not be saved.')}
            </p>
          ) : null}
          {save.isSuccess ? (
            <p className="form-success" role="status">
              Steam credentials saved securely.
            </p>
          ) : null}

          <div className="form-actions">
            <button
              className="primary-action"
              type="submit"
              disabled={save.isPending || status.data?.state === 'unavailable'}
            >
              {save.isPending ? 'Saving…' : configured ? 'Update key' : 'Save'}
            </button>
            {configured && !confirmingRemoval ? (
              <button
                className="text-action danger"
                type="button"
                onClick={() => setConfirmingRemoval(true)}
              >
                Remove credentials
              </button>
            ) : null}
          </div>
        </form>

        {confirmingRemoval ? (
          <div
            className="removal-confirmation"
            role="group"
            aria-label="Confirm credential removal"
          >
            <p>
              Remove the SteamID and API key from Windows Credential Manager?
            </p>
            {remove.isError ? (
              <p className="form-error" role="alert">
                {errorMessage(
                  remove.error,
                  'Steam credentials could not be removed.',
                )}
              </p>
            ) : null}
            <div className="form-actions">
              <button
                className="danger-action"
                type="button"
                disabled={remove.isPending}
                onClick={() => remove.mutate()}
              >
                {remove.isPending ? 'Removing…' : 'Confirm removal'}
              </button>
              <button
                className="text-action"
                type="button"
                disabled={remove.isPending}
                onClick={() => setConfirmingRemoval(false)}
              >
                Cancel
              </button>
            </div>
          </div>
        ) : null}
      </section>

      <section
        className="settings-panel"
        aria-labelledby="library-sources-title"
      >
        <div className="settings-panel-heading">
          <div>
            <p className="eyebrow">Discovery</p>
            <h2 id="library-sources-title">Library sources</h2>
          </div>
        </div>
        <SourceControls />
        <MetadataSettings />
      </section>

      <EmulationSettings />

      <section className="settings-panel" aria-labelledby="diagnostics-title">
        <div className="settings-panel-heading">
          <div>
            <p className="eyebrow">Local diagnostics</p>
            <h2 id="diagnostics-title">Recent logs</h2>
          </div>
        </div>
        <DiagnosticLogPanel />
      </section>

      <section className="settings-panel" aria-labelledby="recovery-title">
        <div className="settings-panel-heading">
          <div>
            <p className="eyebrow">Backup and recovery</p>
            <h2 id="recovery-title">Library snapshot</h2>
          </div>
        </div>
        <RecoveryPanel />
      </section>
    </section>
  )
}

function errorMessage(error: unknown, fallback: string) {
  return typeof error === 'string' && error.length > 0 ? error : fallback
}
