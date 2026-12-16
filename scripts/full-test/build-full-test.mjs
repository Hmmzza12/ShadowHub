// Builds a FULL edition (not the beta) per-user NSIS installer for the owner's own testing, with the sign-in
// form starting at the sandbox Worker. It is never for anyone else: the installer and its SHA-256 go to the
// folder given with --out, with a note saying so. Paddle is the sandbox on the Worker's side; nothing here
// can reach production or Paddle LIVE (the address must be https and name "sandbox").
//   node scripts/full-test/build-full-test.mjs --endpoint https://<sandbox worker> --out <folder>
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { join, resolve } from 'node:path'

function option(name) {
  const at = process.argv.indexOf(name)
  return at < 0 ? '' : (process.argv[at + 1] ?? '')
}
const endpoint = option('--endpoint')
const outArg = option('--out')
if (!endpoint || !outArg) {
  console.error(
    'usage: node scripts/full-test/build-full-test.mjs --endpoint <https sandbox worker> --out <folder>',
  )
  process.exit(2)
}
const url = new URL(endpoint)
if (
  url.protocol !== 'https:' ||
  url.username ||
  url.password ||
  url.search ||
  url.hash ||
  url.pathname !== '/' ||
  !/sandbox/i.test(url.hostname)
) {
  console.error(
    'The endpoint must be the https origin of the sandbox Worker (its name contains "sandbox").',
  )
  process.exit(2)
}
const out = resolve(outArg)
const root = resolve(import.meta.dirname, '..', '..')
const env = { ...process.env, VITE_CLOUD_ENDPOINT: url.origin }
// A full edition: no beta page, no test service, no design preview.
delete env.VITE_BETA
delete env.VITE_TEST_SERVICE
delete env.VITE_DESIGN_PREVIEW

const build = spawnSync(
  'npm',
  ['run', 'tauri', '--', 'build', '--bundles', 'nsis'],
  { cwd: root, env, stdio: 'inherit', shell: true },
)
if (build.status !== 0) process.exit(build.status ?? 1)

// The page must be the full edition (Cloud screens present), carry the sandbox address, and no secret.
function files(folder) {
  return readdirSync(folder).flatMap((name) => {
    const path = join(folder, name)
    return statSync(path).isDirectory() ? files(path) : [path]
  })
}
const page = files(join(root, 'dist'))
  .filter((path) => /\.(js|html|css)$/.test(path))
  .map((path) => readFileSync(path, 'utf8'))
  .join('\n')
const checks = {
  fullEdition: page.includes('Plans & billing'),
  sandboxAddress: page.includes(url.origin),
  noBetaClosure: !page.includes('Cloud arrives after the beta'),
  noSecrets:
    !/(sb_secret_|pdl_(sdbx|live)_apikey_|service_role|PADDLE_API_KEY)/.test(
      page,
    ),
}
console.log('page checks:', JSON.stringify(checks))
if (!Object.values(checks).every(Boolean)) {
  console.error('The page is not the expected full-edition test build.')
  process.exit(1)
}

const folder = join(root, 'src-tauri', 'target', 'release', 'bundle', 'nsis')
const version = JSON.parse(
  readFileSync(join(root, 'src-tauri', 'tauri.conf.json'), 'utf8'),
).version
const built = readdirSync(folder).find(
  (name) => name.includes(`_${version}_`) && name.endsWith('-setup.exe'),
)
if (!built) {
  console.error('No installer was made in', folder)
  process.exit(1)
}
// A different name from the beta installer of the same version, so the two are never confused.
const installer = built.replace('_x64-setup.exe', '_FULL-TEST_x64-setup.exe')
mkdirSync(out, { recursive: true })
copyFileSync(join(folder, built), join(out, installer))
const hash = createHash('sha256')
  .update(readFileSync(join(folder, built)))
  .digest('hex')
  .toUpperCase()
writeFileSync(join(out, `${installer}.sha256.txt`), `${hash}  ${installer}\r\n`)
writeFileSync(
  join(out, 'READ-ME-FIRST.txt'),
  [
    'SHADOW HUB full edition, TEST BUILD. For the owner only. Never send it to anyone else.',
    '',
    `Version ${version}. Unsigned, per-user installer.`,
    'Cloud, sign-in and plans are open. The sign-in form starts at the SANDBOX Worker, and billing there is the',
    'Paddle SANDBOX: use Paddle test cards only, never a real card. It is not the beta and not a release.',
    'Installing it over the beta replaces it; nothing in it is signed or meant to be shared.',
    '',
  ].join('\r\n'),
)
console.log(`${installer}\nSHA-256 ${hash}`)
