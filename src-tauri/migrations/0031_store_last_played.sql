-- D-round B1: the store's own "last played" (Steam's localconfig.vdf LastPlayed), kept beside the store's
-- reported play time and separate from SHADOW HUB's own sessions. Milliseconds since 1970; null when the
-- store did not say. Additive: nothing existing changes.
ALTER TABLE reported_playtime ADD COLUMN last_played_at INTEGER CHECK (last_played_at IS NULL OR last_played_at >= 0);

-- B2: what Steam's public store says about a game (description, makers, release, genres), kept seven
-- days so the page does not ask again. Never holds anything the person wrote.
CREATE TABLE game_info_cache (
    app_id TEXT PRIMARY KEY CHECK (length(app_id) BETWEEN 1 AND 16 AND app_id NOT GLOB '*[^0-9]*'),
    payload_json TEXT NOT NULL CHECK (json_valid(payload_json) AND length(payload_json) <= 65536),
    fetched_at INTEGER NOT NULL CHECK (fetched_at >= 0)
) STRICT;
