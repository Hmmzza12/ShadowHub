-- D95: which Steam game a game added by hand or found by a folder scan was matched to for its pictures, and the
-- next best candidates. The title is looked up on Steam's public store and each result is scored by how alike
-- its title is (case, punctuation, trademark marks, roman and arabic numerals, "Demo", edition words and
-- subtitles do not count against it). A match is used only when it is confident; otherwise the best four are
-- kept here so the person can choose (Game properties › Store match, and the match step of "Add a game").
-- Additive and forward-only: nothing existing is touched. `linked` marks the game the pictures came from
-- (at most one per game) and `chosen` that the person picked it, so it is never matched again on its own.
CREATE TABLE art_matches (
    game_id TEXT NOT NULL CHECK (length(game_id) BETWEEN 1 AND 128),
    store_app_id TEXT NOT NULL CHECK (length(store_app_id) BETWEEN 1 AND 16),
    rank INTEGER NOT NULL CHECK (rank >= 0),
    title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 400),
    score REAL NOT NULL CHECK (score >= 0 AND score <= 1),
    image_url TEXT CHECK (image_url IS NULL OR length(image_url) <= 1024),
    linked INTEGER NOT NULL DEFAULT 0 CHECK (linked IN (0, 1)),
    chosen INTEGER NOT NULL DEFAULT 0 CHECK (chosen IN (0, 1)),
    updated_at INTEGER NOT NULL CHECK (updated_at >= 0),
    PRIMARY KEY (game_id, store_app_id)
) STRICT;
CREATE UNIQUE INDEX ux_art_matches_linked ON art_matches (game_id) WHERE linked = 1;
CREATE INDEX ix_art_matches_rank ON art_matches (game_id, rank);
