import { invoke } from '@tauri-apps/api/core'

/** One saved service key, as the Settings pages see it: never the key itself. */
export interface KeyStatus {
  providerId: 'steam' | 'steamgriddb' | 'igdb'
  state: 'missing' | 'saved' | 'unavailable'
  /** The key's last four characters. */
  ending: string | null
  savedAt: number | null
  /** When the service last accepted the key; null while it was saved without a check. */
  checkedAt: number | null
}

export const KEYS_QUERY = ['provider-keys'] as const

export const keyIpc = {
  statuses: () => invoke<KeyStatus[]>('provider_keys'),
  /** Checks the IGDB keys with Twitch, then saves them in Windows Credential Manager. */
  saveIgdb: (clientId: string, secret: string) =>
    invoke<{ checked: boolean }>('igdb_save_keys', { clientId, secret }),
  removeIgdb: () =>
    invoke<void>('remove_metadata_settings', { providerId: 'igdb' }),
  /** "Check now": asks the service whether the saved key still works. Resolves "accepted". */
  check: (provider: KeyStatus['providerId']) =>
    invoke<'accepted'>('check_provider_key', { provider }),
  openHelp: (service: 'igdb' | 'steam') =>
    invoke<void>('open_key_help', { service }),
}

/** IGDB's save errors in words. */
export function igdbError(error: unknown): string {
  const code = typeof error === 'string' ? error : ''
  switch (code) {
    case 'igdb_bad_format':
      return "Those don't look like Twitch app keys. Copy the Client ID and secret again."
    case 'igdb_refused':
      return 'Twitch didn’t accept these keys. Check them in your Twitch developer console.'
    case 'igdb_keychain':
      return 'Windows Credential Manager could not save the keys.'
    default:
      return code && !code.startsWith('igdb_')
        ? code
        : 'The keys could not be saved. Try again.'
  }
}

/** What "Check now" found, in words. */
export function keyCheckMessage(service: string, outcome: unknown): string {
  switch (outcome) {
    case 'accepted':
      return `${service} accepted the key.`
    case 'key_refused':
      return `${service} didn’t accept the saved key. Change it or remove it.`
    case 'key_unreachable':
      return `${service} could not be reached. Nothing changed; try again later.`
    case 'key_missing':
      return 'No key is saved.'
    case 'key_unavailable':
      return 'Windows Credential Manager could not be read.'
    default:
      return 'The key could not be checked. Try again.'
  }
}
