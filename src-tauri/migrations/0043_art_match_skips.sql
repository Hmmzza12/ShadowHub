-- D100: "Don't match this game" (Game properties > Store match). A game listed here is never matched to a Steam game
-- on its own: nothing looks it up, and nothing it already has (pictures the person picked, a game they chose) is
-- touched. Additive and forward-only.
CREATE TABLE art_match_skips (
    game_id TEXT PRIMARY KEY CHECK (length(game_id) BETWEEN 1 AND 128),
    created_at INTEGER NOT NULL CHECK (created_at >= 0)
) STRICT;
