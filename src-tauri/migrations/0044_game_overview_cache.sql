-- D101: what Steam's store page says that the game page's Overview shows (trailers, screenshots, system requirements,
-- languages), kept so the page does not ask Steam every time it opens. A cache only: it is asked again after a few days.
-- Additive and forward-only.
CREATE TABLE game_overview_cache (
    app_id TEXT PRIMARY KEY CHECK (length(app_id) BETWEEN 1 AND 16 AND app_id NOT GLOB '*[^0-9]*'),
    payload_json TEXT NOT NULL CHECK (json_valid(payload_json) AND length(payload_json) <= 262144),
    fetched_at INTEGER NOT NULL CHECK (fetched_at >= 0)
) STRICT;
