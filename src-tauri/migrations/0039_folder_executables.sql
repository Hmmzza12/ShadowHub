-- D80: the programs a game folder could start, ranked, and the one the person picked.
-- The folder scan lists every program it finds in a game's folder (crash handlers, uninstallers,
-- redistributables, anti-cheat and launcher helpers left out) best first; the best is what Play
-- starts unless the person picked another. The picker comes later; this keeps what it needs.
-- Additive and forward-only: nothing existing is touched. A row is keyed by the folder source and
-- the game's identity there (the folder's path), so it exists before the game's own rows do.
CREATE TABLE folder_executables (
    source_instance_id TEXT NOT NULL CHECK (length(source_instance_id) BETWEEN 1 AND 128),
    source_game_id TEXT NOT NULL CHECK (length(source_game_id) BETWEEN 1 AND 1024),
    path TEXT NOT NULL CHECK (length(path) BETWEEN 1 AND 1024),
    rank INTEGER NOT NULL CHECK (rank >= 1),
    score INTEGER NOT NULL,
    size_bytes INTEGER NOT NULL CHECK (size_bytes >= 0),
    has_icon INTEGER NOT NULL CHECK (has_icon IN (0, 1)),
    chosen INTEGER NOT NULL DEFAULT 0 CHECK (chosen IN (0, 1)),
    seen_at INTEGER NOT NULL CHECK (seen_at >= 0),
    PRIMARY KEY (source_instance_id, source_game_id, path)
) STRICT;
-- At most one choice per game.
CREATE UNIQUE INDEX ux_folder_executables_chosen
    ON folder_executables (source_instance_id, source_game_id)
    WHERE chosen = 1;
CREATE INDEX ix_folder_executables_game
    ON folder_executables (source_instance_id, source_game_id, rank);
