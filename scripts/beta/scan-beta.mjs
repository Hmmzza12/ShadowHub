// Looks inside a beta build for things the friends' build must not carry. The page (JS bundle) is
// checked strictly: the Cloud screens, the local test service and its address are compiled out.
// The program (exe) is only reported: its Cloud code stays but is closed by src-tauri/src/edition.rs
// (tested in src-tauri/tests/beta_edition.rs), so some words (a Paddle host it would validate) remain.
import { readFileSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

/** Must not appear anywhere in the page of a beta build. */
export const PAGE_FORBIDDEN = [
  'Connect to local test service',
  'local test connection',
  '127.0.0.1:8787',
  'TEST PAYMENTS',
  'fixture-alice',
  'Paddle Sandbox',
]

/** Reported for the program, not failed on. */
export const PROGRAM_REPORTED = [
  '127.0.0.1:8787',
  'fixture-alice',
  'paddle.com',
  'workers.dev',
  'supabase.co',
]

/** Which of `words` occur in `text` (case-sensitive). */
export function found(text, words) {
  return words.filter((word) => text.includes(word))
}

/** How often a program names one of `folders`, with either slash, as plain or as wide (UTF-16) text. */
export function localPaths(bytes, folders) {
  const plain = bytes.toString('latin1').toLowerCase()
  const texts = folders.flatMap((folder) => {
    const name = folder.toLowerCase()
    return [name, name.replaceAll('\\', '/')]
  })
  return [...new Set(texts)].reduce(
    (sum, text) =>
      sum +
      plain.split(text).length -
      1 +
      plain.split([...text].join('\0')).length -
      1,
    0,
  )
}

export function scanBeta({ pageFolder, exePath }) {
  const files = readdirSync(pageFolder, { recursive: true })
    .map(String)
    .filter((name) => /\.(js|css|html)$/.test(name))
  const page = {}
  for (const name of files) {
    const hits = found(
      readFileSync(join(pageFolder, name), 'utf8'),
      PAGE_FORBIDDEN,
    )
    if (hits.length) page[name] = hits
  }
  const program = found(
    readFileSync(exePath).toString('latin1'),
    PROGRAM_REPORTED,
  )
  return { pageFiles: files.length, page, program }
}

if (
  process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url
) {
  const [pageFolder, exePath] = process.argv.slice(2)
  const result = scanBeta({ pageFolder, exePath })
  console.log(JSON.stringify(result, null, 2))
  process.exit(Object.keys(result.page).length ? 1 : 0)
}
