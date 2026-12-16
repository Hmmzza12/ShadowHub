-- Public achievement lists (GET /v1/achievements/schema/:appid). Additive: one new table, nothing existing changes.
-- A row is what Steam publishes about a game, the same for everyone: names, descriptions, icon links, the hidden
-- mark and the share of players. It never holds anything about a person, an account, an address or a key.
CREATE TABLE achievement_lists (
 app_id INTEGER NOT NULL CHECK(app_id BETWEEN 1 AND 4294967295),
 language TEXT NOT NULL CHECK(length(language) BETWEEN 1 AND 20),
 body TEXT NOT NULL CHECK(length(body) BETWEEN 2 AND 1500000),
 fetched_at INTEGER NOT NULL CHECK(fetched_at>=0),
 expires_at INTEGER NOT NULL CHECK(expires_at>fetched_at),
 PRIMARY KEY(app_id,language)
) STRICT;
CREATE INDEX achievement_lists_expiry ON achievement_lists(expires_at);
