import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import {
  migrationImport,
  migrationNames,
} from '../scripts/prepare-migration-imports.ts'

const journal = `CREATE TABLE d1_migrations (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE,
  applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
);`

test('file-import fallback preserves exact SQL and produces identical schema', () => {
  const originalDb = new DatabaseSync(':memory:')
  const importDb = new DatabaseSync(':memory:')
  try {
    originalDb.exec(journal)
    importDb.exec(journal)
    for (const name of migrationNames) {
      const original = readFileSync(
        new URL(`../migrations/${name}`, import.meta.url),
      )
      const artifact = migrationImport(name, original)
      assert.deepEqual(artifact.subarray(0, original.length), original)
      originalDb.exec(new TextDecoder().decode(original))
      importDb.exec(new TextDecoder().decode(artifact))
    }
    const schema =
      'SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY name'
    assert.deepEqual(
      importDb.prepare(schema).all(),
      originalDb.prepare(schema).all(),
    )
    assert.deepEqual(
      importDb
        .prepare('SELECT name FROM d1_migrations ORDER BY id')
        .all()
        .map((row) => row.name),
      [...migrationNames],
    )
    assert.deepEqual(importDb.prepare('PRAGMA foreign_key_check').all(), [])
  } finally {
    originalDb.close()
    importDb.close()
  }
})

test('rejects unreviewed or injected migration filenames', () => {
  for (const name of [
    '../0001_cloud.sql',
    "x'); DELETE FROM accounts; --",
    '0004.sql',
  ]) {
    assert.throws(() => migrationImport(name, Buffer.from('SELECT 1;')))
  }
})

test('failed transactional import cannot record a migration or partial schema', () => {
  // Local SQLite transaction models import atomicity; remote behavior is verified
  // separately, not inferred from this fixture.
  const db = new DatabaseSync(':memory:')
  try {
    db.exec(journal)
    db.exec('BEGIN')
    assert.throws(() =>
      db.exec(
        new TextDecoder().decode(
          migrationImport(
            '0001_cloud.sql',
            Buffer.from(
              'CREATE TABLE probe(id INTEGER); INSERT INTO missing_table VALUES (1);',
            ),
          ),
        ),
      ),
    )
    db.exec('ROLLBACK')
    assert.deepEqual(db.prepare('SELECT name FROM d1_migrations').all(), [])
    assert.equal(
      db
        .prepare("SELECT COUNT(*) AS n FROM sqlite_schema WHERE name='probe'")
        .get()?.n,
      0,
    )
  } finally {
    db.close()
  }
})
