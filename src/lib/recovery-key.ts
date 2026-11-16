/**
 * The Cloud recovery key as people see it (G8): its 32 bytes as 16 numbered blocks of four
 * hex characters (0-9, A-F), shown in a 4×4 grid. Twelve standard words (BIP39) hold only
 * 128 bits, so they cannot carry this 256-bit key; the blocks encode the same bytes. The
 * service keeps its own form (base64url); these helpers only convert for display and typing.
 */
const BASE64URL = /^[A-Za-z0-9_-]{43}$/

function fromBase64Url(value: string): Uint8Array | null {
  if (!BASE64URL.test(value)) return null
  const padded = value.replace(/-/g, '+').replace(/_/g, '/') + '='
  try {
    const raw = atob(padded)
    if (raw.length !== 32) return null
    return Uint8Array.from(raw, (c) => c.charCodeAt(0))
  } catch {
    return null
  }
}

function toBase64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
}

/** The key in 16 blocks ("3F9A", …), or null when it is not a 32-byte key. */
export function recoveryBlocks(key: string): string[] | null {
  const bytes = fromBase64Url(key)
  if (!bytes) return null
  const hex = [...bytes]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase()
  return hex.match(/.{4}/g)
}

/** What a person types or pastes back: the blocks (any spacing or dashes) or the raw form. */
export function recoveryFromInput(input: string): string {
  const compact = input.replace(/[\s-]/g, '')
  if (/^[0-9A-Fa-f]{64}$/.test(compact)) {
    const bytes = Uint8Array.from(compact.match(/.{2}/g)!, (pair) =>
      parseInt(pair, 16),
    )
    return toBase64Url(bytes)
  }
  return input.trim()
}
