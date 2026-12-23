-- The lists-only server's own database (wrangler.lists.example.jsonc). Nothing here is about a person.
-- What Steam publishes about a game, the same for everyone. `size` stands before `body` so that adding the sizes
-- up doesn't read the lists. No extra index: on the free plan every index counts as one more written row.
CREATE TABLE achievement_lists (
 app_id INTEGER NOT NULL CHECK(app_id BETWEEN 1 AND 4294967295),
 language TEXT NOT NULL CHECK(length(language) BETWEEN 1 AND 20),
 fetched_at INTEGER NOT NULL CHECK(fetched_at>=0),
 expires_at INTEGER NOT NULL CHECK(expires_at>fetched_at),
 size INTEGER NOT NULL GENERATED ALWAYS AS (length(body)) STORED,
 body TEXT NOT NULL CHECK(length(body) BETWEEN 2 AND 1500000),
 PRIMARY KEY(app_id,language)
) STRICT, WITHOUT ROWID;
-- How many lists were asked from Steam: `hour` and `day` for everyone, and `from:` plus a keyed hash of a network
-- that is different every hour. The `from:` rows are deleted within about two hours.
CREATE TABLE list_counts (
 id TEXT PRIMARY KEY,
 slot INTEGER NOT NULL,
 asked INTEGER NOT NULL CHECK(asked>0)
) STRICT, WITHOUT ROWID;
