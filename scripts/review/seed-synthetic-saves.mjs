// Gives a few synthetic games save backups in a PORTABLE SHADOW HUB test exe, so the Saves
// screens show a real timeline (several snapshots, one pinned) and restore can be tried.
// The save files are made-up text files in a folder beside the exe's folder; nothing outside
// that review folder is read or written.
//
// Usage: node scripts/review/seed-synthetic-saves.mjs <folder containing shadow-hub.exe> <DevTools port> [games]
// Start the exe first with the DevTools port open (see cdp.mjs) and let the library load.

import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { invoke } from './cdp.mjs'

const [exeDirectoryArgument, portArgument, gamesArgument = '3'] =
  process.argv.slice(2)
if (!exeDirectoryArgument || !portArgument) {
  console.error(
    'Usage: seed-synthetic-saves.mjs <exe folder> <DevTools port> [games]',
  )
  process.exit(2)
}
const exeDirectory = resolve(exeDirectoryArgument)
if (!existsSync(join(exeDirectory, 'portable.txt'))) {
  console.error(
    'Refusing: no portable.txt beside the exe, so this is not an isolated test copy.',
  )
  process.exit(2)
}
const port = Number(portArgument)
const games = Math.max(1, Math.min(10, Number(gamesArgument)))
const savesRoot = join(dirname(exeDirectory), 'synthetic-saves')
const filters = { extensions: [], include: [], exclude: [] }

const page = await invoke(port, 'list_library', {
  offset: 0,
  limit: games,
  filter: 'all',
  search: '',
  sort: 'name',
  installedOnly: false,
})
const existing = await invoke(port, 'save_view', { gameId: null })
const covered = new Set(existing.profiles.map((view) => view.profile.gameId))

for (const [index, game] of page.items.entries()) {
  if (covered.has(game.id)) {
    console.log(`${game.title}: already has saves, skipped`)
    continue
  }
  const folder = join(savesRoot, `game-${index + 1}`)
  mkdirSync(folder, { recursive: true })
  const slot = join(folder, 'slot1.sav')
  writeFileSync(slot, `synthetic save for ${game.title}, version 1\n`)
  const profileId = await invoke(port, 'save_profile_create', {
    gameId: game.id,
    gameSourceId: null,
    name: 'Synthetic saves',
    roots: [{ path: folder, filters }],
    confirmed: true,
  })
  // A few versions, so the timeline has history; the oldest one is pinned.
  const versions = index === 0 ? 3 : 2
  const snapshots = []
  for (let version = 1; version <= versions; version++) {
    if (version > 1)
      writeFileSync(
        slot,
        `synthetic save for ${game.title}, version ${version}\n`,
      )
    const result = await invoke(port, 'save_backup', {
      profileId,
      gameClosed: true,
    })
    if (result.snapshotId) snapshots.push(result.snapshotId)
  }
  if (snapshots[0])
    await invoke(port, 'save_pin', { snapshotId: snapshots[0], pinned: true })
  console.log(`${game.title}: ${snapshots.length} snapshots, oldest pinned`)
}
