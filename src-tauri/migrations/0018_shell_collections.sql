-- Step 5.3 shell: user collections and the detail pane state. Additive only.
-- User collections are local and free (owner, 2026-11-04); Cloud sync of collections comes later.
-- Statuses (wanted, backlog, playing, completed) stay in collection_entries and are never stored
-- here; a collection may still use a status name.
CREATE TABLE user_collections (
    id TEXT PRIMARY KEY CHECK (length(trim(id)) > 0),
    name TEXT NOT NULL COLLATE NOCASE UNIQUE
        CHECK (length(trim(name)) BETWEEN 1 AND 80),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL CHECK (updated_at >= created_at)
) STRICT;

CREATE TABLE user_collection_members (
    collection_id TEXT NOT NULL REFERENCES user_collections(id) ON DELETE CASCADE,
    game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
    added_at INTEGER NOT NULL,
    PRIMARY KEY (collection_id, game_id)
) STRICT;

CREATE INDEX ix_user_collection_members_game ON user_collection_members(game_id);

-- The desktop detail pane remembers whether it is open (Step 5.3). Per PC: not part of Cloud
-- settings sync, and changing it leaves updated_at alone.
ALTER TABLE presentation_settings
    ADD COLUMN detail_pane_open INTEGER NOT NULL DEFAULT 1 CHECK (detail_pane_open IN (0, 1));
