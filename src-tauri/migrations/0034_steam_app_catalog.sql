-- Fix round after the second owner test of beta.2, item 2: what Steam's public store says about an app that a
-- person has played but not installed (is it a game, and what is it called), so the library can list it as
-- "Not installed" and the store is not asked about the same app again. Never holds anything the person wrote.
-- Additive: nothing existing changes.
CREATE TABLE steam_app_catalog (
    app_id TEXT PRIMARY KEY CHECK (length(app_id) BETWEEN 1 AND 16 AND app_id NOT GLOB '*[^0-9]*'),
    kind TEXT NOT NULL CHECK (kind IN ('game', 'other', 'unlisted')),
    name TEXT CHECK (name IS NULL OR length(name) BETWEEN 1 AND 200),
    fetched_at INTEGER NOT NULL CHECK (fetched_at >= 0),
    CHECK ((kind = 'game') = (name IS NOT NULL))
) STRICT;
