-- Additive (Settings redesign). Nothing existing changes value.
-- 1. Developer options (System): shows Extensions, Local achievement packs and Save rules. Off by default.
ALTER TABLE ui_preferences ADD COLUMN developer_options INTEGER NOT NULL DEFAULT 0
    CHECK (developer_options IN (0, 1));

-- 2. When a saved key was last checked with its service ("Key ending in 4f2a · checked 2 min ago").
--    Only the time: the key itself stays in Windows Credential Manager. checked_at is NULL when the key
--    was saved while the service could not be reached (saved, not checked yet).
CREATE TABLE provider_key_checks (
    provider_id TEXT PRIMARY KEY CHECK (provider_id IN ('steam', 'steamgriddb', 'igdb')),
    saved_at INTEGER NOT NULL CHECK (saved_at >= 0),
    checked_at INTEGER CHECK (checked_at IS NULL OR checked_at >= 0)
) STRICT;

-- 3. Size limit per game: a save bigger than this is not backed up, and its game's Saves card says why.
--    The existing total limit (cap_bytes) keeps its value and meaning.
ALTER TABLE save_settings ADD COLUMN game_cap_bytes INTEGER
    CHECK (game_cap_bytes IS NULL OR game_cap_bytes >= 1048576);

-- The last backup a profile skipped because of that limit (cleared by its next backup).
CREATE TABLE save_size_skips (
    profile_id TEXT PRIMARY KEY REFERENCES save_profiles(id) ON DELETE CASCADE,
    size_bytes INTEGER NOT NULL CHECK (size_bytes >= 0),
    limit_bytes INTEGER NOT NULL CHECK (limit_bytes >= 1048576),
    skipped_at INTEGER NOT NULL CHECK (skipped_at >= 0)
) STRICT;
