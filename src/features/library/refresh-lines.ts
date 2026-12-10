/**
 * D77: what Game properties says about each metadata provider, in plain words. The refresh worker keeps a
 * state and an error code per provider ("failed" and "credentials_rejected"); those are for the program,
 * not for a person. A provider that is off (never set up, or not available in this build) is not mentioned.
 */
export interface RefreshRow {
  providerId: string
  state: string
  errorCode: string | null
}

export interface ProviderStatus {
  providerId: string
  configured: boolean
  unavailable: boolean
}

/** The names people know the providers by. */
const NAMES: Record<string, string> = {
  igdb: 'IGDB',
  steamgriddb: 'SteamGridDB',
  steam: 'Steam',
}

export function providerName(id: string, known?: Map<string, string>) {
  return (
    known?.get(id) ??
    NAMES[id] ??
    id.replace(/[-_]+/g, ' ').replace(/^./, (first) => first.toUpperCase())
  )
}

/** Codes that mean the provider was never set up or is not there: it is off, so there is nothing to say. */
const OFF = new Set([
  'credentials_missing',
  'keychain_unavailable',
  'provider_unavailable',
])

/**
 * One line per provider that is on, or null for a provider that is off or has nothing to tell.
 * `statuses` is what Settings knows: a provider that is not configured, or unavailable, is off.
 */
export function refreshLine(
  row: RefreshRow,
  statuses: ProviderStatus[] | undefined,
  names?: Map<string, string>,
): string | null {
  const status = statuses?.find((one) => one.providerId === row.providerId)
  if (status && (!status.configured || status.unavailable)) return null
  if (row.errorCode && OFF.has(row.errorCode)) return null
  const name = providerName(row.providerId, names)
  switch (row.state) {
    case 'completed':
      return `${name}: up to date`
    case 'needs_match':
      return `${name}: no match yet. Pick the right game below.`
    case 'failed':
      return row.errorCode === 'credentials_rejected'
        ? `${name}: Not connected`
        : `${name}: could not be reached. Try Refresh again later.`
    // Stopped by the person, or not asked yet: nothing to report.
    default:
      return null
  }
}
