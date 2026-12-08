import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { expect, it } from 'vitest'

/**
 * Idle CPU (measured in step-5-plan §41) must stay where it was: the motion moments are single
 * plays that end, never loops. Nothing under src may ask Anime.js to repeat, alternate or run
 * forever, and no moment may be driven by a timer.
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

it('never asks Anime.js to loop, alternate or run forever, and never drives a moment by a timer', () => {
  const offenders: string[] = []
  for (const file of sources(SRC)) {
    const text = readFileSync(file, 'utf8')
    const usesAnime = /from 'animejs'|import\('animejs'\)/.test(text)
    if (
      usesAnime &&
      /\bloop\b|\balternate\b|Infinity|\bplaybackRate\b/.test(text)
    )
      offenders.push(file)
  }
  for (const name of [
    'moments.ts',
    'motion.ts',
    'pack-1.ts',
    'pack-2.ts',
    'pack-3.ts',
    'intro.ts',
  ]) {
    const text = readFileSync(join(SRC, 'features/motion', name), 'utf8')
    if (/setInterval|requestAnimationFrame/.test(text)) offenders.push(name)
  }
  expect(offenders).toEqual([])
})
