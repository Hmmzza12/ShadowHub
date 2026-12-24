// Builds the SHADOW HUB beta: the page with VITE_BETA=1, the program with `--features beta`, one
// per-user NSIS installer (unsigned), a scan of the result, and the installer plus its SHA-256 in
// the folder given with --out. Never run the two halves apart: a half-applied beta would show
// Cloud in the page or open it in the program.
// --lists names the server for achievement lists (scripts/beta/lists-address.mjs), or `none`. Accounts and payments
// stay closed either way.
// node scripts/beta/build-beta.mjs --out <folder> --lists <https address | none>
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { listsAddress } from './lists-address.mjs'
import { localPaths, scanBeta } from './scan-beta.mjs'

const outIndex = process.argv.indexOf('--out')
if (outIndex < 0 || !process.argv[outIndex + 1]) {
  console.error(
    'usage: node scripts/beta/build-beta.mjs --out <folder> --lists <https address | none>',
  )
  process.exit(2)
}
let lists
try {
  lists = listsAddress(process.argv)
} catch (error) {
  console.error(error.message)
  process.exit(2)
}
const out = resolve(process.argv[outIndex + 1])
const root = resolve(import.meta.dirname, '..', '..')
const env = { ...process.env, VITE_BETA: '1' }
// Never whatever this PC happens to have set.
delete env.VITE_CLOUD_ENDPOINT
if (lists) env.VITE_CLOUD_ENDPOINT = lists
console.log('achievement lists:', lists || 'no server')
delete env.VITE_TEST_SERVICE
delete env.VITE_DESIGN_PREVIEW
// Rust writes the place of its source files into the program. Name them without this PC's folders.
const cargoHome = process.env.CARGO_HOME ?? join(homedir(), '.cargo')
delete env.RUSTFLAGS
env.CARGO_ENCODED_RUSTFLAGS = [
  `--remap-path-prefix=${root}=shadow-hub`,
  `--remap-path-prefix=${cargoHome}=cargo`,
].join('\x1f')
// The same for the C libraries Rust builds (Microsoft's compiler; it drops this start of each path). From the
// user's folder on, because some of them are built through Windows' short names (CARGO~1).
env.CFLAGS = `/d1trimfile:${homedir()}${sep}`
env.CXXFLAGS = env.CFLAGS

const build = spawnSync(
  'npm',
  ['run', 'tauri', '--', 'build', '--features', 'beta', '--bundles', 'nsis'],
  {
    cwd: root,
    env,
    stdio: 'inherit',
    shell: true,
  },
)
if (build.status !== 0) process.exit(build.status ?? 1)

const scan = scanBeta({
  pageFolder: join(root, 'dist'),
  exePath: join(root, 'src-tauri', 'target', 'release', 'shadow-hub.exe'),
})
console.log('scan:', JSON.stringify(scan))
if (Object.keys(scan.page).length) {
  console.error(
    'The page of this beta still carries Cloud or test-service words.',
  )
  process.exit(1)
}

const leaks = localPaths(
  readFileSync(join(root, 'src-tauri', 'target', 'release', 'shadow-hub.exe')),
  [root, homedir()],
)
if (leaks) {
  console.error('The program names folders of this PC, times:', leaks)
  process.exit(1)
}

if (
  lists &&
  !readFileSync(join(root, 'src-tauri', 'target', 'release', 'shadow-hub.exe'))
    .toString('latin1')
    .includes(lists)
) {
  console.error('The program does not carry the achievement-list address.')
  process.exit(1)
}

const folder = join(root, 'src-tauri', 'target', 'release', 'bundle', 'nsis')
// Earlier versions' installers stay in this folder; take the one for the version just built.
const version = JSON.parse(
  readFileSync(join(root, 'src-tauri', 'tauri.conf.json'), 'utf8'),
).version
const installer = readdirSync(folder).find(
  (name) => name.includes(`_${version}_`) && name.endsWith('-setup.exe'),
)
if (!installer) {
  console.error('No installer was made in', folder)
  process.exit(1)
}
mkdirSync(out, { recursive: true })
copyFileSync(join(folder, installer), join(out, installer))
const hash = createHash('sha256')
  .update(readFileSync(join(folder, installer)))
  .digest('hex')
  .toUpperCase()
writeFileSync(join(out, `${installer}.sha256.txt`), `${hash}  ${installer}\r\n`)
console.log(`${installer}\nSHA-256 ${hash}`)
