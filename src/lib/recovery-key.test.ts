import { expect, it } from 'vitest'
import { parseRecovery, recoveryWords } from './recovery-key'

// 32 synthetic bytes 0x00..0x1f, in the service's base64url form.
const KEY = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8'

it('shows the same 32 bytes as 24 standard words that read back to the same key', () => {
  const words = recoveryWords(KEY)!
  expect(words).toHaveLength(24)
  expect(parseRecovery(words.join(' '))).toEqual({ key: KEY })
  // Any case, numbering and spacing; the first four letters of each word are enough.
  const typed = words
    .map((word, i) => `${i + 1}. ${word.slice(0, 4).toUpperCase()}`)
    .join('\n')
  expect(parseRecovery(typed)).toEqual({ key: KEY })
})

it('names the word that does not look right, and catches a wrong but real word', () => {
  const words = recoveryWords(KEY)!
  const typo = [...words]
  typo[6] = 'zzzz'
  expect(parseRecovery(typo.join(' '))).toEqual({
    error: 'Word 7 doesn’t look right.',
  })
  // Two real words swapped: the checksum catches it.
  const swapped = [...words]
  ;[swapped[2], swapped[3]] = [swapped[3]!, swapped[2]!]
  const result = parseRecovery(swapped.join(' '))
  if (words[2] !== words[3])
    expect(result).toEqual({
      error:
        'One of the words doesn’t match the others. Check each word and its order against your saved key.',
    })
  expect(parseRecovery(words.slice(0, 23).join(' '))).toEqual({
    error: 'Your recovery key has 24 words; this has 23.',
  })
})

it('still reads the 16 hex blocks saved during testing and the raw form', () => {
  const blocks =
    '0001-0203 0405-0607-0809-0a0b-0c0d-0e0f-1011-1213-1415-1617-1819-1a1b-1c1d-1e1f'
  expect(parseRecovery(blocks)).toEqual({ key: KEY })
  expect(parseRecovery(` ${KEY} `)).toEqual({ key: KEY })
  expect(recoveryWords('not-a-key')).toBeNull()
})
