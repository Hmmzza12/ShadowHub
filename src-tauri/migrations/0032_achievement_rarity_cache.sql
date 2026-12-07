-- Fix round after the owner's test of beta.2, item 2: Steam's public "how many players unlocked each
-- achievement" figures (GetGlobalAchievementPercentagesForApp, no key), kept seven days so a game's page
-- and the library do not ask again. Never holds anything the person wrote. Additive: nothing existing changes.
CREATE TABLE achievement_rarity_cache (
    app_id TEXT PRIMARY KEY CHECK (length(app_id) BETWEEN 1 AND 16 AND app_id NOT GLOB '*[^0-9]*'),
    payload_json TEXT NOT NULL CHECK (json_valid(payload_json) AND length(payload_json) <= 262144),
    fetched_at INTEGER NOT NULL CHECK (fetched_at >= 0)
) STRICT;
