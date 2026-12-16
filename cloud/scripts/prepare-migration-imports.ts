// Deployment fallback for D1 /query trigger parsing failures. This script only
// prepares files; it neither authenticates nor modifies any database.
import { Buffer } from 'node:buffer'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const migrationNames = [
  '0001_cloud.sql',
  '0002_paddle.sql',
  '0003_auth.sql',
  '0004_cloud_tiers.sql',
  '0005_library_sync.sql',
  '0006_restore_points.sql',
  '0007_granted_plans.sql',
  '0008_achievement_lists.sql',
] as const

export function migrationImport(name: string, original: Buffer): Buffer {
  if (!migrationNames.some((allowed) => allowed === name)) {
    throw new Error('Only the reviewed Cloud migrations are supported')
  }
  // Preserve every original byte, including Windows line endings and triggers.
  // The journal insert is part of the same file import, not a later success claim.
  return Buffer.concat([
    original,
    Buffer.from(`\nINSERT INTO "d1_migrations" (name) VALUES ('${name}');\n`),
  ])
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const cloudRoot = fileURLToPath(new URL('../', import.meta.url))
  const output = resolve(cloudRoot, '.wrangler/migration-imports')
  mkdirSync(output, { recursive: true })
  for (const name of migrationNames) {
    writeFileSync(
      resolve(output, name),
      migrationImport(
        name,
        readFileSync(resolve(cloudRoot, 'migrations', name)),
      ),
      { flag: 'wx' },
    )
    console.log(`Prepared .wrangler/migration-imports/${name}`)
  }
}
