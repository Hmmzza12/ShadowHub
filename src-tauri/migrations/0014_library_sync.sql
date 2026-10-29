-- Library and settings sync (Step 3A). Local-only state for the encrypted library
-- document; no library, save or provider data changes shape.
CREATE TABLE library_sync_state (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
    remote_profile_id TEXT,
    remote_head TEXT,
    -- The last merged document this PC applied: the base for stamping local edits.
    base_json TEXT CHECK (base_json IS NULL OR json_valid(base_json)),
    first_sync_done INTEGER NOT NULL DEFAULT 0 CHECK (first_sync_done IN (0, 1)),
    settings_choice TEXT CHECK (settings_choice IS NULL OR settings_choice IN ('keep_local', 'use_cloud')),
    -- This PC's state before the first sync or a large change, for "Undo".
    undo_json TEXT CHECK (undo_json IS NULL OR json_valid(undo_json)),
    undo_until INTEGER,
    -- An automatic sync found a first sync or a large change: nothing was applied.
    pending_review INTEGER NOT NULL DEFAULT 0 CHECK (pending_review IN (0, 1)),
    last_sync INTEGER,
    error_code TEXT
) STRICT;
INSERT INTO library_sync_state (singleton) VALUES (1);

-- Generated keys for games no store, catalogue or ROM identity names.
CREATE TABLE game_sync_keys (
    game_id TEXT PRIMARY KEY REFERENCES games(id) ON DELETE CASCADE,
    personal_key TEXT NOT NULL UNIQUE CHECK (personal_key LIKE 'personal:%')
) STRICT;
