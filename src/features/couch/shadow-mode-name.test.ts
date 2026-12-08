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
  it('leaves no "TV mode" or "TV settings" in any text a person reads', () => {
    const offenders: string[] = []
    for (const file of sources(SRC)) {
      readFileSync(file, 'utf8')
        .split('\n')
        .forEach((line, index) => {
          const text = line.trim()
          const comment =
            text.startsWith('//') ||
            text.startsWith('/*') ||
            text.startsWith('*')
          if (!comment && /TV mode|TV Mode|TV settings/.test(line))
            offenders.push(`${relative(SRC, file)}:${index + 1}`)
        })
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
