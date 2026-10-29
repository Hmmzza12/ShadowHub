-- Local games that have been through a library sync. A game seen for the first
-- time (installed, scanned or added later) takes the synced decisions instead of
-- publishing its own defaults over them.
CREATE TABLE library_sync_games (
    game_id TEXT PRIMARY KEY REFERENCES games(id) ON DELETE CASCADE
) STRICT;
