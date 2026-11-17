import { entropyToMnemonic, mnemonicToEntropy } from '@scure/bip39'
import { wordlist } from '@scure/bip39/wordlists/english.js'

/**
 * The Cloud recovery key as people see it (G8): its 32 bytes (256 bits) as the 24 numbered
 * words of the standard BIP39 English list, whose last word carries a checksum, shown in a 6×4
 * grid. The service keeps its own form (base64url); these helpers only convert for display and
 * for typing it back. Keys saved during testing as 16 hex blocks are still read.
 */
const BASE64URL = /^[A-Za-z0-9_-]{43}$/
const HEX = /^[0-9A-Fa-f]{64}$/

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

/** The key as 24 words, or null when it is not a 32-byte key. */
export function recoveryWords(key: string): string[] | null {
  const bytes = fromBase64Url(key)
  return bytes ? entropyToMnemonic(bytes, wordlist).split(' ') : null
}

/** A typed word: the whole word or its first four letters (unique in the BIP39 list). */
function lookUp(token: string): string | null {
  if (wordlist.includes(token)) return token
  if (token.length < 4) return null
  const matches = wordlist.filter((word) => word.startsWith(token.slice(0, 4)))
  return matches.length === 1 && matches[0]!.startsWith(token)
    ? matches[0]!
    : null
}

export type ParsedRecovery = { key: string } | { error: string }

/**
 * What a person types or pastes back: the 24 words (any case, spacing or numbering; the first
 * four letters of each are enough), the 16 hex blocks from testing, or the raw form.
 */
export function parseRecovery(input: string): ParsedRecovery {
  const compact = input.replace(/[\s-]/g, '')
  if (HEX.test(compact)) {
    const bytes = Uint8Array.from(compact.match(/.{2}/g)!, (pair) =>
      parseInt(pair, 16),
    )
    return { key: toBase64Url(bytes) }
  }
  const trimmed = input.trim()
  if (BASE64URL.test(trimmed)) return { key: trimmed }
  const tokens = input
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter(Boolean)
  if (tokens.length !== 24)
    return {
      error: `Your recovery key has 24 words; this has ${tokens.length}.`,
    }
  const words: string[] = []
  for (const [index, token] of tokens.entries()) {
    const word = lookUp(token)
    if (!word) return { error: `Word ${index + 1} doesn’t look right.` }
    words.push(word)
  }
  try {
    return { key: toBase64Url(mnemonicToEntropy(words.join(' '), wordlist)) }
  } catch {
    // Every word is real but the last word's checksum does not match: one is in the wrong
    // place or swapped for another real word.
    return {
      error:
        'One of the words doesn’t match the others. Check each word and its order against your saved key.',
    }
  }
}
