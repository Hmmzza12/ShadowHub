import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { metadataError, metadataIpc } from '@/lib/metadata-ipc'
import { ArtworkSettings } from './artwork-settings'

export function MetadataSettings() {
  const status = useQuery({
    queryKey: ['metadata-settings'],
    queryFn: metadataIpc.settings,
    retry: false,
  })
  return (
    <section className="settings-panel">
      <h2>Metadata & artwork</h2>
      <p>
        Optional personal API credentials stay in the Windows keychain, outside
        exports and portable data. Refresh is manual; cached details remain
        available without credentials.
      </p>
      {['igdb', 'steamgriddb'].map((id) => (
        <ProviderForm
          key={id}
          id={id}
          configured={
            status.data?.find((p) => p.providerId === id)?.configured ?? false
          }
        />
      ))}
      {status.isError && (
        <p role="alert">Could not read provider configuration.</p>
      )}
      <ArtworkSettings />
      <p>
        IGDB data is attributed to IGDB. Artwork retains its provider and artist
        credit. Commercial distribution requires a separate provider-terms
        review.
      </p>
    </section>
  )
}
function ProviderForm({ id, configured }: { id: string; configured: boolean }) {
  const [clientId, setClientId] = useState('')
  const [secret, setSecret] = useState('')
  const [removing, setRemoving] = useState(false)
  const client = useQueryClient()
  const change = useMutation({
    mutationFn: (remove: boolean) =>
      remove
        ? metadataIpc.removeSettings(id)
        : metadataIpc.saveSettings(id, clientId, secret),
    onSettled: () => setSecret(''),
    onSuccess: () => {
      setRemoving(false)
      return client.invalidateQueries({ queryKey: ['metadata-settings'] })
    },
  })
  return (
    <form
      className="provider-form"
      onSubmit={(e) => {
        e.preventDefault()
        change.mutate(false)
      }}
    >
      <h3>
        {id === 'igdb' ? 'IGDB / Twitch' : 'SteamGridDB'} —{' '}
        {configured ? 'Configured' : 'Not configured'}
      </h3>
      {id === 'igdb' && (
        <label>
          Twitch client ID
          <input
            required
            autoComplete="off"
            value={clientId}
            onChange={(e) => setClientId(e.target.value)}
            maxLength={128}
          />
        </label>
      )}
      <label>
        {id === 'igdb' ? 'Twitch client secret' : 'API key'}
        <input
          type="password"
          required
          autoComplete="off"
          value={secret}
          onChange={(e) => setSecret(e.target.value)}
          maxLength={512}
        />
      </label>
      <button disabled={change.isPending}>Save credentials</button>
      {configured && (
        <button
          type="button"
          disabled={change.isPending}
          onClick={() => (removing ? change.mutate(true) : setRemoving(true))}
        >
          {removing ? 'Confirm removal' : 'Remove credentials'}
        </button>
      )}
      {removing && (
        <button type="button" onClick={() => setRemoving(false)}>
          Keep credentials
        </button>
      )}
      {change.isError && <p role="alert">{metadataError(change.error)}</p>}
      {change.isSuccess && <p role="status">Provider configuration updated.</p>}
    </form>
  )
}
