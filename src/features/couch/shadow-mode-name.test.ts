import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { markShadowModeSeen, shadowModeSeen } from './shadow-mode-seen'

/**
 * D69: the big-screen mode is called Shadow Mode in everything a person reads. Internal names, routes
 * (/tv) and settings keys stay "tv"; only the words changed.
 */
const SRC = resolve(__dirname, '../..')

function sources(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name)
    if (entry.isDirectory()) return sources(path)
    return /\.(ts|tsx)$/.test(entry.name) && !/\.test\./.test(entry.name)
      ? [path]
      : []
  })
}

describe('the name Shadow Mode (D69)', () => {
  it('is the only name in any text a person reads; "TV" is left for a real television', () => {
    const offenders: string[] = []
    for (const file of sources(SRC)) {
      // Comments out, then one line: a text that wraps in the source ("TV" / "mode") is found too.
      const text = readFileSync(file, 'utf8')
        .split('\n')
        .filter((line) => !/^\s*(\/\/|\/\*|\*)/.test(line))
        .join(' ')
        .replace(/\s+/g, ' ')
      for (const [found] of text.matchAll(
        /\bTV (mode|settings?|style|button|layout)\b|\bon TV\b|aria-label="TV"/gi,
      ))
        offenders.push(`${relative(SRC, file)}: ${found}`)
    }
    expect(offenders).toEqual([])
  })

  it('remembers that Shadow Mode has been used, so its tooltip stops explaining it', () => {
    window.localStorage.clear()
    expect(shadowModeSeen()).toBe(false)
    markShadowModeSeen()
    expect(shadowModeSeen()).toBe(true)
  })
})
