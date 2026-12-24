import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { SAVE_ERROR_GROUPS, SAVE_ERROR_UNKNOWN, saveError } from './save-errors'

const rust = join(process.cwd(), 'src-tauri', 'src')
const saves = join(rust, 'saves')
const files = [
  ...readdirSync(saves)
    .filter((name) => !name.includes('_tests'))
    .map((name) => join(saves, name)),
  join(rust, 'save_commands.rs'),
  join(rust, 'sources', 'steam', 'save_locations.rs'),
  join(rust, 'local_achievements', 'windows.rs'),
]
/** Not errors: command and event names, log fields. */
const NAMES = [
  'save_command_failed',
  'save_profile_backup_failed',
  'save_post_session_failed',
  'save_suggestion_not_approved',
]

/** Every code in the engine's own source. */
function engineCodes() {
  const codes = new Set<string>()
  const commands = new Set<string>()
  for (const file of files) {
    const text = readFileSync(file, 'utf8').split(
      /#\[cfg\(test\)\]\s*mod tests/,
    )[0]!
    for (const [, name] of text.matchAll(/pub async fn (save_\w+)/g))
      commands.add(name!)
    for (const [, code] of text.matchAll(
      /"((?:save|restore|invalid|unsupported|synthetic)_[a-z_]+|local_disk_path_required|file_[a-z_]+|final_path_unavailable)"/g,
    ))
      codes.add(code!)
  }
  return [...codes].filter(
    (code) => !commands.has(code) && !NAMES.includes(code),
  )
}

it('has words for every error the save engine can give, and never shows a code', () => {
  const codes = engineCodes()
  expect(codes.length).toBeGreaterThan(120)
  expect(
    codes.filter((code) => saveError(code) === SAVE_ERROR_UNKNOWN),
  ).toEqual([])
  for (const code of [...codes, 'save_something_new', 'anything at all'])
    expect(saveError(code)).not.toMatch(/[a-z]_[a-z]/)
})

it('says each code once, and says when a restore was put back', () => {
  const all = SAVE_ERROR_GROUPS.flatMap((group) => group.codes)
  expect(new Set(all).size).toBe(all.length)
  expect(
    saveError(
      'restore_stage_write_failed: originals restored; safety snapshot retained',
    ),
  ).toMatch(/^The restore stopped and your saves were put back as they were\./)
  expect(saveError(new Error('save_path_missing'))).toBe(
    'This folder can’t be found. Choose where the saves are now.',
  )
  expect(saveError('save_something_new')).toBe(SAVE_ERROR_UNKNOWN)
})

it('says how big a folder really is', () => {
  const GB = 1024 ** 3
  expect(saveError(`save_folder_too_big:${Math.round(3.4 * GB)}`)).toMatch(
    /^This folder holds 3\.4 GB\. The most that can be backed up is 2 GB\./,
  )
  expect(saveError(`save_folder_too_big:${2 * GB + 1}`)).toMatch(
    /^This folder holds just over 2 GB\./,
  )
  expect(saveError(`save_folder_too_big:${40 * GB}+`)).toMatch(
    /^This folder holds more than 40\.0 GB\./,
  )
  expect(saveError('save_folder_too_many_files:5120')).toContain('5,120 files')
  expect(saveError('save_folder_file_too_big:314572800')).toContain('300 MB')
})
