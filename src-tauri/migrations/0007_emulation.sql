-- Phase 6 emulator configuration and ROM inventory. ROM bytes never enter SQLite.
CREATE TABLE emulator_profiles (
    id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 128),
    name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 128),
    preset_kind TEXT CHECK (preset_kind IS NULL OR length(preset_kind) BETWEEN 1 AND 64),
    platform TEXT NOT NULL CHECK (length(trim(platform)) BETWEEN 1 AND 64),
    executable_path TEXT NOT NULL CHECK (length(trim(executable_path)) BETWEEN 1 AND 32768),
    argument_template TEXT NOT NULL CHECK (length(argument_template) BETWEEN 1 AND 4096),
    working_directory TEXT CHECK (working_directory IS NULL OR length(trim(working_directory)) BETWEEN 1 AND 32768),
    supported_extensions_json TEXT NOT NULL
        CHECK (json_valid(supported_extensions_json) AND json_type(supported_extensions_json) = 'array' AND length(supported_extensions_json) <= 8192),
    created_at INTEGER NOT NULL CHECK (created_at >= 0),
    updated_at INTEGER NOT NULL CHECK (updated_at >= created_at)
) STRICT;
CREATE INDEX ix_emulator_profiles_platform_name ON emulator_profiles(platform, name, id);

CREATE TABLE rom_sources (
    id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 128),
    label TEXT NOT NULL CHECK (length(trim(label)) BETWEEN 1 AND 128),
    directory_path TEXT NOT NULL CHECK (length(trim(directory_path)) BETWEEN 1 AND 32768),
    directory_key TEXT NOT NULL CHECK (length(trim(directory_key)) BETWEEN 1 AND 32768),
    platform TEXT NOT NULL CHECK (length(trim(platform)) BETWEEN 1 AND 64),
    emulator_profile_id TEXT NOT NULL REFERENCES emulator_profiles(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
    supported_extensions_json TEXT NOT NULL
        CHECK (json_valid(supported_extensions_json) AND json_type(supported_extensions_json) = 'array' AND length(supported_extensions_json) <= 8192),
    recursive INTEGER NOT NULL DEFAULT 1 CHECK (recursive IN (0, 1)),
    enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    created_at INTEGER NOT NULL CHECK (created_at >= 0),
    updated_at INTEGER NOT NULL CHECK (updated_at >= created_at),
    UNIQUE(directory_key, platform)
) STRICT;
CREATE INDEX ix_rom_sources_profile ON rom_sources(emulator_profile_id, id);
CREATE INDEX ix_rom_sources_enabled ON rom_sources(enabled, id);

CREATE TABLE rom_groups (
    id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 128),
    rom_source_id TEXT NOT NULL REFERENCES rom_sources(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
    group_key TEXT NOT NULL CHECK (length(group_key) BETWEEN 1 AND 1024),
    imported_title TEXT NOT NULL CHECK (length(trim(imported_title)) BETWEEN 1 AND 512),
    user_title_override TEXT CHECK (user_title_override IS NULL OR length(trim(user_title_override)) BETWEEN 1 AND 512),
    created_at INTEGER NOT NULL CHECK (created_at >= 0),
    updated_at INTEGER NOT NULL CHECK (updated_at >= created_at),
    UNIQUE(rom_source_id, group_key),
    UNIQUE(id, rom_source_id)
) STRICT;
CREATE INDEX ix_rom_groups_source_title ON rom_groups(rom_source_id, imported_title, id);

CREATE TABLE rom_files (
    id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 128),
    rom_source_id TEXT NOT NULL REFERENCES rom_sources(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
    rom_group_id TEXT NOT NULL,
    relative_path TEXT NOT NULL CHECK (length(trim(relative_path)) BETWEEN 1 AND 32768),
    normalized_relative_path TEXT NOT NULL CHECK (length(trim(normalized_relative_path)) BETWEEN 1 AND 32768),
    file_size INTEGER NOT NULL CHECK (file_size >= 0),
    modified_at INTEGER NOT NULL CHECK (modified_at >= 0),
    disc_number INTEGER CHECK (disc_number IS NULL OR disc_number BETWEEN 1 AND 99),
    is_playlist INTEGER NOT NULL DEFAULT 0 CHECK (is_playlist IN (0, 1)),
    available INTEGER NOT NULL DEFAULT 1 CHECK (available IN (0, 1)),
    last_seen_at INTEGER NOT NULL CHECK (last_seen_at >= 0),
    UNIQUE(rom_source_id, normalized_relative_path),
    UNIQUE(id, rom_group_id),
    FOREIGN KEY (rom_group_id, rom_source_id) REFERENCES rom_groups(id, rom_source_id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;
CREATE INDEX ix_rom_files_group_available ON rom_files(rom_group_id, available DESC, is_playlist DESC, disc_number, normalized_relative_path);
CREATE INDEX ix_rom_files_source_seen ON rom_files(rom_source_id, last_seen_at);

CREATE TABLE rom_launch_preferences (
    rom_group_id TEXT PRIMARY KEY REFERENCES rom_groups(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
    emulator_profile_id TEXT NOT NULL REFERENCES emulator_profiles(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
    rom_file_id TEXT NOT NULL,
    updated_at INTEGER NOT NULL CHECK (updated_at >= 0),
    FOREIGN KEY (rom_file_id, rom_group_id) REFERENCES rom_files(id, rom_group_id) ON UPDATE RESTRICT ON DELETE RESTRICT
) STRICT;
CREATE INDEX ix_rom_launch_preferences_profile ON rom_launch_preferences(emulator_profile_id, rom_group_id);
