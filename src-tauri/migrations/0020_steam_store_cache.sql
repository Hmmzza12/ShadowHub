-- Additive: Steam's public review summary and news per Steam app (D30). A cache only: each game
-- is asked when its details open, at most daily (reviews) or every few hours (news).
CREATE TABLE steam_store_cache (
    app_id TEXT NOT NULL CHECK (length(app_id) BETWEEN 1 AND 16 AND app_id NOT GLOB '*[^0-9]*'),
    kind TEXT NOT NULL CHECK (kind IN ('reviews', 'news')),
    payload_json TEXT NOT NULL CHECK (json_valid(payload_json) AND length(payload_json) <= 262144),
    fetched_at INTEGER NOT NULL CHECK (fetched_at >= 0),
    PRIMARY KEY (app_id, kind)
) STRICT;
