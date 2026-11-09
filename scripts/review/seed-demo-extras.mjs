// Adds favorites and two collections to a PORTABLE SHADOW HUB test exe's synthetic library,
// so the Favorites lists, collection screens and TV stacks have something to show.
//
// Usage: node scripts/review/seed-demo-extras.mjs <folder containing shadow-hub.exe> <DevTools port>
// Start the exe first with the DevTools port open (see cdp.mjs) and let the library load.

import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { invoke } from './cdp.mjs'

const [exeDirectoryArgument, portArgument] = process.argv.slice(2)
if (!exeDirectoryArgument || !portArgument) {
  console.error('Usage: seed-demo-extras.mjs <exe folder> <DevTools port>')
  process.exit(2)
}
if (!existsSync(join(resolve(exeDirectoryArgument), 'portable.txt'))) {
  console.error(
    'Refusing: no portable.txt beside the exe, so this is not an isolated test copy.',
  )
  process.exit(2)
}
const port = Number(portArgument)

const page = await invoke(port, 'list_library', {
  offset: 0,
  limit: 24,
  filter: 'all',
  search: '',
  sort: 'name',
  installedOnly: false,
})
const ids = page.items.map((game) => game.id)

for (const gameId of ids.slice(0, 5)) {
  const details = await invoke(port, 'metadata_details', { gameId })
  if (details.collection?.favorite) continue
  await invoke(port, 'save_collection', {
    entry: {
      gameId,
      favorite: true,
      status: details.collection?.status ?? null,
      hidden: details.collection?.hidden ?? false,
      updatedAt: details.collection?.updatedAt ?? 0,
    },
    expectedRevision: details.revision,
  })
}
console.log('5 favorites')

const existing = await invoke(port, 'list_collections')
for (const [name, games] of [
  ['Couch co-op', ids.slice(5, 13)],
  ['Next up', ids.slice(13, 16)],
]) {
  if (existing.some((collection) => collection.name === name)) continue
  const collection = await invoke(port, 'create_collection', { name })
  await invoke(port, 'add_to_collection', { id: collection.id, gameIds: games })
  console.log(`${name}: ${games.length} games`)
}
