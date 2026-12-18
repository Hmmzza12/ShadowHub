// Builds src/features/settings/licences.json: the open-source licences of the software SHADOW HUB ships
// with, read from the real dependencies (Settings › About). Rust: `cargo metadata` for the app's own
// dependency graph (normal dependencies only, not build tools or tests). JavaScript: the packages the app
// bundles (production dependencies and everything they depend on), read from node_modules.
//
// Run with `npm run licences`. When cargo or node_modules can't be read, the file on disk is kept as it is.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const out = join(root, 'src', 'features', 'settings', 'licences.json')

function rust() {
  const text = execFileSync(
    'cargo',
    // Only what Windows builds use: crates for other systems are left out.
    [
      'metadata',
      '--format-version',
      '1',
      '--offline',
      '--locked',
      '--filter-platform',
      'x86_64-pc-windows-msvc',
    ],
    {
      cwd: join(root, 'src-tauri'),
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
    },
  )
  const meta = JSON.parse(text)
  const packages = new Map(meta.packages.map((p) => [p.id, p]))
  const nodes = new Map(meta.resolve.nodes.map((n) => [n.id, n]))
  const app = meta.resolve.root ?? meta.workspace_members[0]
  // Walk normal (runtime) dependencies from the app; build scripts and dev-dependencies are not shipped.
  const seen = new Set()
  const queue = [app]
  while (queue.length) {
    const id = queue.pop()
    if (seen.has(id)) continue
    seen.add(id)
    for (const dep of nodes.get(id)?.deps ?? []) {
      const runtime = dep.dep_kinds.some((kind) => kind.kind === null)
      if (runtime) queue.push(dep.pkg)
    }
  }
  seen.delete(app)
  return [...seen].map((id) => {
    const p = packages.get(id)
    return {
      name: p.name,
      version: p.version,
      licence:
        p.license ?? (p.license_file ? 'See its licence file' : 'Unknown'),
      kind: 'Rust',
    }
  })
}

function javascript() {
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const result = []
  const seen = new Set()
  const queue = Object.keys(manifest.dependencies ?? {}).map((name) => [
    name,
    root,
  ])
  while (queue.length) {
    const [name, from] = queue.pop()
    const dir = resolvePackage(name, from)
    if (!dir || seen.has(dir)) continue
    seen.add(dir)
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
    result.push({
      name: pkg.name,
      version: pkg.version,
      licence: licenceOf(pkg),
      kind: 'JavaScript',
    })
    for (const dep of Object.keys(pkg.dependencies ?? {}))
      queue.push([dep, dir])
  }
  return result
}

// Node's lookup: the nearest node_modules up from the package that asks.
function resolvePackage(name, from) {
  let dir = from
  for (;;) {
    const candidate = join(dir, 'node_modules', name)
    if (existsSync(join(candidate, 'package.json'))) return candidate
    const parent = dirname(dir)
    if (parent === dir || !parent.startsWith(root)) return null
    dir = parent
  }
}

function licenceOf(pkg) {
  if (typeof pkg.license === 'string') return pkg.license
  if (pkg.license?.type) return pkg.license.type
  if (Array.isArray(pkg.licenses))
    return pkg.licenses.map((l) => l.type ?? l).join(' OR ')
  return 'Unknown'
}

function unique(list) {
  const map = new Map()
  for (const item of list)
    map.set(`${item.kind}:${item.name}@${item.version}`, item)
  return [...map.values()].sort(
    (a, b) =>
      a.name.localeCompare(b.name, 'en') ||
      a.version.localeCompare(b.version, 'en') ||
      a.kind.localeCompare(b.kind, 'en'),
  )
}

// Projects studied while writing SHADOW HUB's own code: none of their code is included, but they are named.
const credits = [
  {
    name: 'SuccessStory (Playnite extension)',
    version: 'studied for achievement ideas, no code included',
    licence: 'MIT',
    kind: 'Credit',
  },
  {
    name: 'rcheevos (RetroAchievements)',
    version: 'studied for system numbers, no code included',
    licence: 'MIT',
    kind: 'Credit',
  },
]

try {
  const list = unique([...rust(), ...javascript(), ...credits])
  writeFileSync(out, JSON.stringify(list, null, 2) + '\n')
  console.log(`licences.json: ${list.length} packages`)
} catch (error) {
  console.warn(
    `licences.json kept as it is: ${error instanceof Error ? error.message.split('\n')[0] : error}`,
  )
}
