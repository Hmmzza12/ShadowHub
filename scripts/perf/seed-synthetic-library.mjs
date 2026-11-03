// Seeds a synthetic 5,000-game library into a PORTABLE SHADOW HUB data root, for budget
// measurements (docs: Step 5 plan §6). Same rows as the Phase 1 acceptance test
// `synthetic_5000_game_library_keeps_bounded_paging_fast`: one "synthetic" source, owned
// associations and title provenance. No artwork, no saves, no personal data.
//
// Usage: node scripts/perf/seed-synthetic-library.mjs <folder containing shadow-hub.exe> [count]
// Run the exe once first (so migrations create the database), close it, then seed.

import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const [exeDirectoryArgument, countArgument = '5000'] = process.argv.slice(2)
if (!exeDirectoryArgument) {
  console.error('Usage: seed-synthetic-library.mjs <exe folder> [count]')
  process.exit(2)
}
const exeDirectory = resolve(exeDirectoryArgument)
const count = Number.parseInt(countArgument, 10)
if (!Number.isInteger(count) || count < 1 || count > 100_000) {
  console.error('Count must be an integer from 1 to 100000.')
  process.exit(2)
}
if (!existsSync(join(exeDirectory, 'portable.txt'))) {
  console.error(
    'Refusing: no portable.txt next to the exe, so this is not an isolated data root.',
  )
  process.exit(2)
}
const databasePath = join(exeDirectory, 'data', 'shadow-hub.db')
if (!existsSync(databasePath)) {
  console.error(
    'No database yet: start the exe once in this folder, close it, then seed.',
  )
  process.exit(2)
}

const database = new DatabaseSync(databasePath)
database.exec('PRAGMA foreign_keys = ON')
const existing = database.prepare('SELECT count(*) AS n FROM games').get().n
if (existing !== 0) {
  console.error(`Refusing: the library already holds ${existing} games.`)
  process.exit(2)
}

const width = String(count - 1).length
const pad = (index) => String(index).padStart(Math.max(width, 5), '0')
const insertGame = database.prepare(
  'INSERT INTO games (id, title, title_sort, created_at, updated_at) VALUES (?, ?, ?, 1, 1)',
)
const insertSource = database.prepare(
  "INSERT INTO game_sources (id, game_id, source_instance_id, external_id, ownership_status, first_seen_at, last_seen_at) VALUES (?, ?, 'synthetic', ?, 'owned', 1, 1)",
)
const insertProvenance = database.prepare(
  "INSERT INTO field_provenance (game_id, field_name, provenance_kind, game_source_id, provider_id, updated_at) VALUES (?, 'title', 'source', ?, NULL, 1)",
)

const started = performance.now()
database.exec('BEGIN')
try {
  database.exec(
    "INSERT INTO source_instances (id, source_type_id, display_name, enabled, created_at, updated_at) VALUES ('synthetic', 'synthetic', 'Synthetic acceptance source', 1, 1, 1)",
  )
  for (let index = 0; index < count; index += 1) {
    const gameId = `game-${pad(index)}`
    const associationId = `association-${pad(index)}`
    insertGame.run(gameId, `Game ${pad(index)}`, `game ${pad(index)}`)
    insertSource.run(associationId, gameId, String(index))
    insertProvenance.run(gameId, associationId)
  }
  database.prepare('UPDATE library_meta SET library_revision = ?').run(count)
  database.exec('COMMIT')
} catch (error) {
  database.exec('ROLLBACK')
  throw error
}
database.close()
console.log(
  `Seeded ${count} synthetic games in ${Math.round(performance.now() - started)} ms.`,
)
