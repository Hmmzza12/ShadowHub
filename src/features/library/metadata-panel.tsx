import { useState, type ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  metadataError,
  metadataIpc,
  type GameDetails,
  type MetadataField,
  type CatalogueMatch,
} from '@/lib/metadata-ipc'
import { CachedArtwork } from './cached-artwork'
import { MetadataEditor } from './metadata-editor'
import { refreshLine } from './refresh-lines'

const fieldOrder = [
  'summary',
  'genres',
  'release_date',
  'developers',
  'publishers',
  'franchises',
  'metrics',
  'completion_times',
  'controller',
  'languages',
  'requirements',
]
export function MetadataPanel({
  gameId,
  children,
  platformHint,
}: {
  gameId: string
  children?: ReactNode
  platformHint?: string
}) {
  const client = useQueryClient()
  const details = useQuery({
    queryKey: ['metadata', 'details', gameId],
    queryFn: () => metadataIpc.details(gameId),
    refetchInterval: 3000,
    retry: false,
  })
  // Which providers are on, and what people call them, for the lines under "Refresh this game".
  const providers = useQuery({
    queryKey: ['metadata', 'providers'],
    queryFn: () => metadataIpc.providers(),
    staleTime: 60_000,
    retry: false,
  })
  const statuses = useQuery({
    queryKey: ['metadata', 'provider-settings'],
    queryFn: () => metadataIpc.settings(),
    staleTime: 30_000,
    retry: false,
  })
  const update = async () => {
    await Promise.all([
      client.invalidateQueries({ queryKey: ['metadata'] }),
      client.invalidateQueries({ queryKey: ['library'] }),
      client.invalidateQueries({ queryKey: ['artwork'] }),
    ])
  }
  const collection = useMutation({
    mutationFn: (entry: NonNullable<GameDetails['collection']>) =>
      metadataIpc.collection(entry, details.data!.revision),
    onSuccess: update,
  })
  const refresh = useMutation({
    mutationFn: () => metadataIpc.refresh([gameId]),
    onSuccess: update,
  })
  const artwork = useMutation({
    mutationFn: metadataIpc.selectArtwork,
    onSuccess: update,
  })
  const [picker, setPicker] = useState(false)
  if (!details.data)
    return (
      <>
        <p role={details.isError ? 'alert' : 'status'}>
          {details.isError
            ? 'Cached details could not be loaded. Close and reopen to retry.'
            : 'Loading cached details…'}
        </p>
        {children}
      </>
    )
  const d = details.data
  const entry = d.collection ?? {
    gameId,
    favorite: false,
    status: null,
    hidden: false,
    updatedAt: 0,
  }
  const chosen = (kind: string) =>
    d.artwork.find((a) => a.kind === kind && a.selected && a.relativePath)
  return (
    <section className="metadata-panel" aria-label="Game details">
      {chosen('hero') && (
        <CachedArtwork
          id={chosen('hero')!.id}
          alt={`${d.title} hero`}
          className="detail-hero"
        />
      )}
      <div className="detail-heading">
        <CachedArtwork
          id={chosen('cover')?.id}
          alt={`${d.title} cover`}
          className="detail-cover"
        />
        <div>
          {chosen('logo') && (
            <CachedArtwork
              id={chosen('logo')!.id}
              alt={`${d.title} logo`}
              className="detail-logo"
            />
          )}
          <h3>{d.title}</h3>
          <div className="collection-actions">
            <label>
              <input
                type="checkbox"
                checked={entry.favorite}
                disabled={collection.isPending}
                onChange={(e) =>
                  collection.mutate({ ...entry, favorite: e.target.checked })
                }
              />{' '}
              Favorite
            </label>
            <label>
              Collection status
              <select
                value={entry.status ?? ''}
                disabled={collection.isPending}
                onChange={(e) =>
                  collection.mutate({
                    ...entry,
                    status: e.target.value || null,
                  })
                }
              >
                <option value="">None</option>
                <option value="wanted">Wishlist</option>
                <option value="backlog">Backlog</option>
                <option value="playing">Playing</option>
                <option value="completed">Completed</option>
              </select>
            </label>
            <label>
              <input
                type="checkbox"
                checked={entry.hidden}
                disabled={collection.isPending}
                onChange={(e) =>
                  collection.mutate({ ...entry, hidden: e.target.checked })
                }
              />{' '}
              Hidden
            </label>
          </div>
          <p>Collection labels do not imply ownership or installation.</p>
        </div>
      </div>
      {collection.isError && (
        <p role="alert">{metadataError(collection.error)}</p>
      )}
      {children}
      <div className="metadata-sections">
        {d.fields
          .filter((f) => f.valueJson !== null)
          .sort(
            (a, b) =>
              fieldOrder.indexOf(a.fieldName) - fieldOrder.indexOf(b.fieldName),
          )
          .map((field) => (
            <section key={field.fieldName}>
              <h3>{fieldLabel(field.fieldName)}</h3>
              <FieldValue field={field} />
              <p className="provenance">
                {field.provenanceKind === 'user'
                  ? 'Your correction · protected from refresh'
                  : `Provider: ${field.providerId ?? 'unknown'}`}{' '}
                · {new Date(field.updatedAt).toLocaleString()}
              </p>
            </section>
          ))}
      </div>
      {d.artwork.some(
        (a) => a.kind === 'screenshot' && a.selected && a.relativePath,
      ) && (
        <section>
          <h3>Screenshots</h3>
          <div className="screenshot-gallery">
            {d.artwork
              .filter(
                (a) => a.kind === 'screenshot' && a.selected && a.relativePath,
              )
              .map((a) => (
                <figure key={a.id}>
                  <CachedArtwork id={a.id} alt={`${d.title} screenshot`} />
                  <figcaption>{a.attribution}</figcaption>
                </figure>
              ))}
          </div>
        </section>
      )}
      <p className="provenance">
        {d.artwork
          .filter((a) => a.selected)
          .map((a) => a.attribution)
          .filter((v, i, all) => all.indexOf(v) === i)
          .join(' · ')}
      </p>
      <div className="detail-tools">
        <button
          type="button"
          disabled={refresh.isPending}
          onClick={() => refresh.mutate()}
        >
          Refresh this game
        </button>
        <button
          type="button"
          onClick={() => setPicker(!picker)}
          aria-expanded={picker}
        >
          Choose artwork
        </button>
      </div>
      {(refresh.isError || artwork.isError) && (
        <p role="alert">{metadataError(refresh.error ?? artwork.error)}</p>
      )}
      {d.refresh.map((r) => {
        // Plain words, and nothing at all for a provider that is off (D77).
        const line = refreshLine(
          r,
          statuses.data,
          new Map(providers.data ?? []),
        )
        return line ? (
          <p key={r.providerId} className="provenance">
            {line}
          </p>
        ) : null
      })}
      {picker && (
        <section aria-label="Artwork choices">
          <p>
            Selections are cached locally and protected from refresh. Network
            access is needed only for uncached artwork.
          </p>
          {d.artwork.length === 0 && (
            <p>
              No artwork candidates yet. Configure a provider, fix its match,
              then refresh.
            </p>
          )}
          <div className="artwork-picker">
            {d.artwork.map((a) => (
              <figure key={a.id}>
                <CachedArtwork
                  id={a.relativePath ? a.id : undefined}
                  preview={a.relativePath ? undefined : a.sourceUrl}
                  alt={`${d.title} ${a.kind}`}
                />
                <figcaption>
                  {a.kind} · {a.attribution}
                  {a.manual ? ' · your selection' : ''}
                </figcaption>
                <button
                  type="button"
                  disabled={artwork.isPending}
                  onClick={() => artwork.mutate(a.id)}
                >
                  {a.selected ? 'Keep selection' : 'Use artwork'}
                </button>
              </figure>
            ))}
          </div>
        </section>
      )}
      <MatchEditor details={d} onSaved={update} platformHint={platformHint} />
      <MetadataEditor details={d} onSaved={update} />
      {d.audit.length > 0 && (
        <details>
          <summary>
            Correction and identity history ({d.audit.length} recent entries)
          </summary>
          <ul className="metadata-audit">
            {d.audit.map((a) => (
              <li key={a.id}>
                <strong>{fieldLabel(a.fieldName)}</strong> ·{' '}
                {new Date(a.recordedAt).toLocaleString()}
                <details>
                  <summary>Previous values / decision</summary>
                  <pre>
                    {JSON.stringify(JSON.parse(a.payloadJson), null, 2)}
                  </pre>
                </details>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  )
}
function fieldLabel(field: string) {
  return (
    (
      {
        summary: 'Overview',
        release_date: 'Release date',
        completion_times: 'How long to beat',
        controller: 'Controller support',
        requirements: 'System requirements',
      } as Record<string, string>
    )[field] ?? field.replaceAll('_', ' ').replace(/^./, (c) => c.toUpperCase())
  )
}
function FieldValue({ field }: { field: MetadataField }) {
  const value: unknown = JSON.parse(field.valueJson!)
  if (field.fieldName === 'release_date' && typeof value === 'number')
    return <p>{new Date(value * 1000).toLocaleDateString()}</p>
  if (field.fieldName === 'completion_times') {
    const v = value as {
      mainMinutes?: number
      extrasMinutes?: number
      completionistMinutes?: number
      source: string
      observedAt: number
    }
    return (
      <>
        <dl className="facts">
          {(
            [
              ['Main story', v.mainMinutes],
              ['Main + extras', v.extrasMinutes],
              ['Completionist', v.completionistMinutes],
            ] as const
          )
            .filter(([, n]) => n != null)
            .map(([label, n]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{(n! / 60).toFixed(1)} hours</dd>
              </div>
            ))}
        </dl>
        <p>
          Source: {v.source} · recorded{' '}
          {new Date(v.observedAt).toLocaleDateString()}. Community estimates,
          not your tracked playtime.
        </p>
      </>
    )
  }
  if (field.fieldName === 'metrics')
    return (
      <div className="metric-list">
        {(
          value as {
            kind: string
            provider: string
            value: number
            scale: number | null
            observedAt: number
          }[]
        ).map((m, i) => (
          <div key={i}>
            <strong>
              {m.value.toLocaleString()}
              {m.scale != null ? ` / ${m.scale}` : ''}
            </strong>
            <span>
              {fieldLabel(m.kind)} · {m.provider}
            </span>
            <small>{new Date(m.observedAt).toLocaleDateString()}</small>
          </div>
        ))}
      </div>
    )
  return <StructuredValue value={value} />
}
function StructuredValue({ value }: { value: unknown }) {
  if (value == null) return <span>Unknown</span>
  if (Array.isArray(value))
    return <p>{value.length ? value.map(String).join(', ') : 'Not reported'}</p>
  if (typeof value === 'object')
    return (
      <dl className="facts">
        {Object.entries(value)
          .filter(([, v]) => v != null && v !== '')
          .map(([k, v]) => (
            <div key={k}>
              <dt>
                {k
                  .replace(/([A-Z])/g, ' $1')
                  .replace(/^./, (c) => c.toUpperCase())}
              </dt>
              <dd>
                <StructuredValue value={v} />
              </dd>
            </div>
          ))}
      </dl>
    )
  return (
    <span className="preserve-lines">
      {typeof value === 'boolean' ? (value ? 'Yes' : 'No') : String(value)}
    </span>
  )
}
function MatchEditor({
  details,
  onSaved,
  platformHint,
}: {
  details: GameDetails
  onSaved: () => Promise<void>
  platformHint?: string
}) {
  const [provider, setProvider] = useState('igdb')
  const providers = useQuery({
    queryKey: ['metadata-providers'],
    queryFn: metadataIpc.providers,
    retry: false,
  })
  const [query, setQuery] = useState(details.title)
  const [candidate, setCandidate] = useState<CatalogueMatch | null>(null)
  const [removing, setRemoving] = useState(false)
  const search = useMutation({
    mutationFn: () => metadataIpc.search(provider, query, platformHint),
  })
  const save = useMutation({
    mutationFn: () =>
      metadataIpc.match(
        details.gameId,
        provider,
        removing ? null : candidate!.providerMatchId,
        details.revision,
      ),
    onSuccess: async () => {
      setCandidate(null)
      setRemoving(false)
      await onSaved()
    },
  })
  return (
    <details>
      <summary>Fix match / link catalogue</summary>
      <p>
        Choose the exact edition and platform. Removing a match disables
        automatic matching for that provider; it does not erase cached or
        user-authored data.
      </p>
      {platformHint ? (
        <p className="field-help">
          Results matching {platformHint} are shown first; other platforms
          remain available for manual correction.
        </p>
      ) : null}
      <ul>
        {details.matches.map((m) => (
          <li key={m.providerId}>
            {m.providerId}:{' '}
            {m.disabled ? 'Automatic matching disabled' : m.matchId}
            {m.manual ? ' · your decision' : ''}
          </li>
        ))}
      </ul>
      <form
        className="inline-form"
        onSubmit={(e) => {
          e.preventDefault()
          setCandidate(null)
          setRemoving(false)
          search.mutate()
        }}
      >
        <label>
          Provider
          <select
            value={provider}
            onChange={(e) => {
              setProvider(e.target.value)
              search.reset()
              setCandidate(null)
              setRemoving(false)
            }}
          >
            <option value="igdb">IGDB</option>
            <option value="steamgriddb">SteamGridDB</option>
            {providers.data
              ?.filter(([id]) => id !== 'igdb' && id !== 'steamgriddb')
              .map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
          </select>
        </label>
        <label>
          Search catalogue
          <input
            required
            maxLength={256}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <button disabled={search.isPending || save.isPending}>
          {search.isPending ? 'Searching…' : 'Search'}
        </button>
      </form>
      {search.isSuccess && search.data.length === 0 && (
        <p>No candidates found.</p>
      )}
      <div className="match-results">
        {search.data?.map((c) => (
          <button
            type="button"
            key={c.providerMatchId}
            onClick={() => {
              setCandidate(c)
              setRemoving(false)
            }}
            disabled={save.isPending}
          >
            <CachedArtwork preview={c.coverUrl} alt={c.displayName} />
            <strong>{c.displayName}</strong>
            <span>
              {c.releaseDate
                ? new Date(c.releaseDate * 1000).getUTCFullYear()
                : 'Year not reported'}{' '}
              · {c.platforms.join(', ') || 'Platform not reported'}
            </span>
          </button>
        ))}
      </div>
      <button
        type="button"
        disabled={save.isPending}
        onClick={() => {
          setRemoving(true)
          setCandidate(null)
        }}
      >
        Remove match & disable auto-match
      </button>
      {(candidate || removing) && (
        <div className="confirmation">
          <p>
            {removing
              ? `Disable ${provider} matching?`
              : `Use ${candidate!.displayName} (${candidate!.providerMatchId}) from ${provider}? Existing user corrections remain protected.`}
          </p>
          <button
            type="button"
            disabled={save.isPending}
            onClick={() => save.mutate()}
          >
            {save.isPending ? 'Saving…' : 'Confirm match decision'}
          </button>
          <button
            type="button"
            disabled={save.isPending}
            onClick={() => {
              setCandidate(null)
              setRemoving(false)
            }}
          >
            Cancel
          </button>
        </div>
      )}
      {(search.isError || save.isError) && (
        <p role="alert">{metadataError(search.error ?? save.error)}</p>
      )}
    </details>
  )
}
