import { formatBytes } from './format-bytes'

/**
 * What went wrong with saves, in words: what happened, then what to do. The save engine answers with a code;
 * the code goes to the log (`save_command_failed`), never to the person. A code belongs to the first group that
 * names it, and `save-errors.test.ts` checks every code the engine has against this list.
 */
interface Group {
  /** The words, or how to say them with the number the engine puts after the code ("save_folder_too_big:123"). */
  says: string | ((number: Amount | null) => string)
  codes: string[]
}

interface Amount {
  value: number
  /** There is more: the engine stopped counting. */
  more: boolean
}
const size = (amount: Amount, most: string) => {
  const words = formatBytes(amount.value)
  // "2.0 GB, and 2 GB is the most" would read like a mistake.
  if (words.replace('.0', '') === most) return `just over ${most}`
  return amount.more ? `more than ${words}` : words
}
const count = (amount: Amount) =>
  `${amount.more ? 'more than ' : ''}${amount.value.toLocaleString()}`

export const SAVE_ERROR_GROUPS: Group[] = [
  {
    says: 'This folder can’t be found. Choose where the saves are now.',
    codes: [
      'save_path_missing',
      'save_folder_missing',
      'save_root_unavailable',
      'restore_root_missing',
    ],
  },
  {
    says: 'This folder is a link to another place, so it isn’t used. Choose the real folder instead.',
    codes: ['save_path_link', 'file_identity_unavailable_or_linked'],
  },
  {
    says: 'This file is only in OneDrive. Open it once or make it available offline.',
    codes: ['save_file_online_only'],
  },
  {
    says: 'SHADOW HUB can’t open its own backup folder. Check that its drive is connected, then start SHADOW HUB again.',
    codes: ['save_data_folder_unavailable', 'save_storage_unavailable'],
  },
  {
    says: 'The copy couldn’t be written. Check that the drive isn’t full, then try again.',
    codes: [
      'save_storage_write_failed',
      'save_storage_flush_failed',
      'save_stage_create_failed',
      'save_move_failed_or_conflict',
      'restore_stage_write_failed',
      'restore_stage_flush_failed',
      'restore_directory_create_failed',
      'save_restore_batch_safety_failed',
    ],
  },
  {
    says: 'The game is still running. Close it, then try again.',
    codes: ['save_game_still_running', 'save_process_identity_unavailable'],
  },
  {
    says: 'A save file is in use. Close the game, wait a moment, then try again.',
    codes: [
      'save_file_busy_or_unavailable',
      'save_restore_file_busy_or_unavailable',
      'save_directory_busy_or_unavailable',
    ],
  },
  {
    says: 'The saves changed while they were being copied. Close the game, then try again.',
    codes: ['save_tree_changed_retry', 'save_unstable_file'],
  },
  {
    says: 'Another backup or restore is running. Wait until it is done, then try again.',
    codes: ['save_operation_busy', 'save_library_restore_pending'],
  },
  {
    says: 'SHADOW HUB couldn’t check whether the game is closed. Close it, then try again.',
    codes: [
      'save_activity_check_failed',
      'save_activity_scope_limit',
      'save_activity_worker_failed',
    ],
  },
  {
    says: 'Confirm that the game is closed, then try again.',
    codes: [
      'save_close_game_confirmation_required',
      'save_restore_confirmation_required',
      'save_recovery_confirmation_required',
    ],
  },
  {
    says: 'Windows didn’t let SHADOW HUB read these saves. Check that you can open the folder yourself, then try again.',
    codes: [
      'save_path_unavailable',
      'save_directory_unreadable',
      'save_file_unavailable',
      'save_read_failed',
      'restore_read_failed',
      'file_unavailable',
      'final_path_unavailable',
    ],
  },
  {
    says: 'This is a whole drive. Choose the folder on it where the game keeps its saves.',
    codes: ['save_root_drive'],
  },
  {
    says: 'This is one of Windows’ own folders, so it can’t be used. Choose the game’s own save folder.',
    codes: ['save_root_windows'],
  },
  {
    says: 'This is the folder Windows keeps all programs in. Choose the game’s own folder inside it.',
    codes: ['save_root_programs'],
  },
  {
    says: 'This is one of your main folders, with much more in it than one game’s saves. Choose the game’s own folder inside it.',
    codes: ['save_root_personal'],
  },
  {
    says: 'This folder holds a whole game library, not one game’s saves. Choose the game’s own save folder.',
    codes: ['save_root_library'],
  },
  {
    says: 'This file is directly on a drive, not in a folder. Put it in a folder of its own, then choose that folder.',
    codes: ['save_root_file_on_drive'],
  },
  {
    says: (amount) =>
      `This folder holds ${amount ? size(amount, '2 GB') : 'too much'}. The most that can be backed up is 2 GB. Choose a smaller folder, or only the save files.`,
    codes: ['save_folder_too_big'],
  },
  {
    says: (amount) =>
      `This folder has ${amount ? count(amount) : 'too many'} files. The most that can be backed up is 4,096. Choose a smaller folder, or only the save files.`,
    codes: ['save_folder_too_many_files'],
  },
  {
    says: (amount) =>
      `This folder has ${amount ? count(amount) : 'too many'} files and folders in it. The most that can be looked through is 8,192. Choose a smaller folder.`,
    codes: ['save_folder_too_many_items'],
  },
  {
    says: (amount) =>
      `One file in this folder is ${amount ? size(amount, '256 MB') : 'too big'}. The most for one file is 256 MB. Choose the folder with only the saves in it.`,
    codes: ['save_folder_file_too_big'],
  },
  {
    says: (amount) =>
      `These folders hold ${amount ? size(amount, '2 GB') : 'too much'} together. The most that can be backed up is 2 GB. Choose fewer or smaller folders.`,
    codes: ['save_folders_too_big'],
  },
  {
    says: (amount) =>
      `These folders have ${amount ? count(amount) : 'too many'} files together. The most that can be backed up is 4,096. Choose fewer or smaller folders.`,
    codes: ['save_folders_too_many_files'],
  },
  {
    says: (amount) =>
      `This folder holds ${amount ? formatBytes(amount.value) : 'more'}, over the size limit per game you set. Choose a smaller folder, or raise the limit in Settings › Saves & backups.`,
    codes: ['save_folder_over_game_cap'],
  },
  {
    says: 'There is a link to another place inside this folder. Links aren’t followed, so it can’t be backed up. Choose a folder without links.',
    codes: ['save_folder_has_link'],
  },
  {
    says: 'A file or folder in here has a name Windows can’t use safely. Rename it, or choose another folder.',
    codes: ['save_folder_name_unusable'],
  },
  {
    says: 'This folder holds SHADOW HUB’s own data. Choose the game’s save folder instead.',
    codes: ['save_root_overlaps_storage'],
  },
  {
    says: 'Two of these folders are the same or one is inside the other. Keep only one of them.',
    codes: ['save_overlapping_roots', 'save_overlapping_or_invalid_path'],
  },
  {
    says: 'This path can’t be used. Choose a folder on this PC, with its full path (for example C:\\Games\\Saves).',
    codes: [
      'save_absolute_path_required',
      'local_disk_path_required',
      'save_path_encoding',
      'invalid_path_encoding',
      'save_encoding_failed',
      'invalid_save_root',
      'save_unsupported_os',
    ],
  },
  {
    says: 'This isn’t an ordinary file or folder, so it can’t be backed up. Choose the game’s save folder.',
    codes: ['save_root_not_regular', 'save_file_not_regular'],
  },
  {
    says: 'This folder isn’t the one you approved any more. Check the path, then approve it again in Profile settings.',
    codes: [
      'save_root_replaced_revalidate',
      'save_root_kind_changed',
      'save_path_changed',
      'save_restore_path_changed',
      'save_profile_revalidation_required',
      'save_scope_confirmation_required',
      'restore_file_scope_mismatch',
    ],
  },
  {
    says: 'There is too much in this folder to back up. Choose a smaller folder, or only the save files.',
    codes: [
      'save_file_count_limit',
      'save_size_limit',
      'save_traversal_limit',
      'save_export_limit',
      'save_storage_inventory_limit',
    ],
  },
  {
    says: 'Choose between 1 and 16 folders.',
    codes: ['save_root_count_limit', 'invalid_save_root_count'],
  },
  {
    says: 'These saves are bigger than the size limit per game, so they weren’t backed up. Raise the limit in Settings › Saves & backups.',
    codes: ['save_game_cap_reached'],
  },
  {
    says: 'The total limit for all backups is reached. Existing copies were kept. Raise it in Settings › Saves & backups.',
    codes: ['save_local_cap_reached_keep_existing_backups'],
  },
  {
    says: 'This copy is damaged or incomplete, so it isn’t used. Try an earlier one.',
    codes: [
      'save_content_corrupt',
      'save_content_missing',
      'save_manifest_corrupt',
      'save_manifest_integrity',
      'save_manifest_unreadable',
      'save_filename',
      'save_unsafe_filename',
      'invalid_save_manifest',
      'invalid_save_entry',
      'invalid_save_snapshot',
      'invalid_save_reason',
      'invalid_restore_path',
      'invalid_restore_entry',
    ],
  },
  {
    says: 'The safety copy of this restore isn’t there any more, so nothing was changed.',
    codes: ['save_safety_snapshot_missing'],
  },
  {
    says: 'An earlier restore didn’t finish. Close the game, then use Recover originals first.',
    codes: [
      'save_restore_recovery_required',
      'save_restore_needs_recovery_no_further_writes',
      'save_restore_artifacts_require_recovery',
      'save_recovery_state_unavailable',
      'save_restore_batch_interrupted',
      'synthetic_restore_interruption',
    ],
  },
  {
    says: 'The saves changed after this restore stopped, so nothing more was touched. Copy the folder somewhere safe, then choose which files to keep.',
    codes: [
      'restore_artifact_conflict',
      'restore_current_content_changed',
      'restore_external_conflict',
      'restore_new_file_conflict',
      'restore_original_missing',
      'restore_parent_missing',
      'restore_stage_missing',
      'restore_unexpected_original',
      'restore_unexpected_stage',
      'save_restore_rename_conflict',
      'invalid_restore_journal',
      'invalid_restore_step',
      'invalid_save_journal',
      'invalid_save_restore_history',
      'save_job_missing',
    ],
  },
  {
    says: 'The saves changed since the preview. Preview again before restoring.',
    codes: ['save_restore_batch_invalid', 'save_restore_batch_missing'],
  },
  {
    says: 'Nothing to restore: every game is already at that date or has no version from before it.',
    codes: ['save_restore_nothing_to_change'],
  },
  {
    says: 'This restore can no longer be undone: its safety copies were removed or it was already undone.',
    codes: ['save_restore_undo_unavailable'],
  },
  {
    says: 'Some games couldn’t be backed up; the others were. Try each one by itself to see why.',
    codes: ['save_some_profiles_backup_failed'],
  },
  {
    says: 'This game or save profile isn’t there any more. Close this page and open it again.',
    codes: [
      'save_profile_missing',
      'save_profile_changed',
      'save_source_mismatch',
      'invalid_save_profile',
    ],
  },
  {
    says: 'Give the profile a name of 1 to 80 letters.',
    codes: ['save_profile_name_invalid', 'invalid_save_profile_name'],
  },
  {
    says: 'SHADOW HUB keeps at most 256 save profiles, and all of them are used. Use one you have.',
    codes: ['save_profile_limit'],
  },
  {
    says: 'This limit isn’t allowed. Choose another value.',
    codes: ['invalid_save_policy'],
  },
  {
    says: 'The file filters aren’t valid. Write extensions like ".sav", and use at most 32 of each.',
    codes: [
      'invalid_save_extension',
      'invalid_save_filters',
      'save_filter_limit',
      'unsupported_save_pattern',
    ],
  },
  {
    says: 'This rule can’t be used for this game. Check it against the example, or choose the folder yourself.',
    codes: [
      'invalid_save_definition',
      'invalid_save_compatibility',
      'unsupported_save_template',
      'save_definition_game_mismatch',
      'save_definition_limit',
      'save_definition_source_mismatch_or_ambiguous',
    ],
  },
  {
    says: 'SHADOW HUB couldn’t look for this game’s saves. Choose the folder yourself with Add folder.',
    codes: [
      'save_discovery_base_unavailable',
      'save_discovery_candidate_limit',
      'save_discovery_database',
      'save_discovery_installation_limit',
      'save_discovery_profile_limit',
      'save_discovery_selection_empty_or_ambiguous',
      'save_discovery_unavailable',
      'save_discovery_worker_failed',
      'save_steam_account_limit',
      'save_steam_identity_invalid',
      'save_steam_root_unavailable',
      'save_steam_userdata_unavailable',
    ],
  },
  {
    says: 'This copy doesn’t fit the save folders on this PC. Check the game’s save profile, then try again.',
    codes: [
      'save_import_content_corrupt',
      'save_import_content_missing',
      'save_import_file_root_mismatch',
      'save_import_identity_collision',
      'save_import_mapping_invalid',
      'save_import_root_unmapped',
    ],
  },
  {
    says: 'Old copies couldn’t be removed yet. Your saves are fine; SHADOW HUB tries again later.',
    codes: [
      'save_cleanup_pending',
      'save_retention_cleanup_pending',
      'save_retention_pending',
      'save_retention_unavailable',
      'save_retention_unexpected_content',
    ],
  },
  {
    says: 'File Explorer could not be opened. Try again, or open the path shown yourself.',
    codes: ['save_folder_open_failed'],
  },
  {
    says: 'SHADOW HUB is closing, so this was stopped. Start it again, then try once more.',
    codes: ['save_cancelled'],
  },
  {
    says: 'SHADOW HUB couldn’t read or write its own save list. Start it again, then try once more.',
    codes: ['save_database_failed', 'save_worker_failed'],
  },
]

export const SAVE_ERROR_UNKNOWN =
  'That didn’t work. Close the game and try again. If it keeps happening, export diagnostics in Settings and send them with your report.'

const words = new Map(
  SAVE_ERROR_GROUPS.flatMap((group) =>
    group.codes.map((code) => [code, group.says] as const),
  ),
)

function amountIn(text: string): Amount | null {
  const found = /^[a-z_]+:(\d+)(\+?)$/.exec(text)
  return found ? { value: Number(found[1]), more: found[2] === '+' } : null
}

/** The code alone: a restore that was put back says so after it. */
export function saveErrorCode(error: unknown) {
  return (error instanceof Error ? error.message : String(error)).split(':')[0]!
}

export function saveError(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  const says = words.get(saveErrorCode(error)) ?? SAVE_ERROR_UNKNOWN
  const known = typeof says === 'string' ? says : says(amountIn(text))
  return text.includes('originals restored')
    ? `The restore stopped and your saves were put back as they were. ${known}`
    : known
}
