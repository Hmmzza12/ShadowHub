import { expect, it } from 'vitest'
import { recoveryBlocks, recoveryFromInput } from './recovery-key'

// 32 synthetic bytes 0x00..0x1f, in the service's base64url form.
const KEY = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8'

it('shows the same 32 bytes as 16 numbered blocks of four hex characters', () => {
  const blocks = recoveryBlocks(KEY)!
  expect(blocks).toHaveLength(16)
  expect(blocks.slice(0, 2)).toEqual(['0001', '0203'])
  expect(blocks.at(-1)).toBe('1E1F')
})

it('reads the blocks back with any spacing, dashes or case, and keeps the raw form', () => {
  const typed = recoveryBlocks(KEY)!.join('-').toLowerCase()
  expect(recoveryFromInput(typed)).toBe(KEY)
  expect(recoveryFromInput(recoveryBlocks(KEY)!.join(' '))).toBe(KEY)
  expect(recoveryFromInput(` ${KEY} `)).toBe(KEY)
})

it('does not turn something else into a key', () => {
  expect(recoveryBlocks('not-a-key')).toBeNull()
  expect(recoveryFromInput('1234-5678')).toBe('1234-5678')
})
