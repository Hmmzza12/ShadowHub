-- Additive (D48, D52): the Wishlist. Games from the Store that the person wants (Steam first), kept
-- on this PC only. "Wanted" merges into it: a Wanted game that is owned becomes Backlog, one that
-- is not owned stays listed (now shown on the Wishlist page); one notice explains it once.
CREATE TABLE wishlist_entries (
    id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 64),
    store_id TEXT NOT NULL CHECK (store_id IN ('steam')),
    external_id TEXT NOT NULL CHECK (length(external_id) BETWEEN 1 AND 16 AND external_id NOT GLOB '*[^0-9]*'),
    title TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 256),
    added_at INTEGER NOT NULL CHECK (added_at >= 0),
    UNIQUE (store_id, external_id)
) STRICT;

CREATE TABLE wishlist_meta (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    notice_seen INTEGER NOT NULL DEFAULT 0 CHECK (notice_seen IN (0, 1)),
    moved_to_backlog INTEGER NOT NULL DEFAULT 0 CHECK (moved_to_backlog >= 0),
    kept_on_wishlist INTEGER NOT NULL DEFAULT 0 CHECK (kept_on_wishlist >= 0)
) STRICT;

INSERT INTO wishlist_meta (singleton, notice_seen, moved_to_backlog, kept_on_wishlist)
VALUES (
    1,
    CASE WHEN EXISTS (SELECT 1 FROM collection_entries WHERE status = 'wanted') THEN 0 ELSE 1 END,
    (SELECT COUNT(*) FROM collection_entries c
      WHERE c.status = 'wanted'
        AND EXISTS (SELECT 1 FROM game_sources gs WHERE gs.game_id = c.game_id AND gs.ownership_status = 'owned')),
    (SELECT COUNT(*) FROM collection_entries c
      WHERE c.status = 'wanted'
        AND NOT EXISTS (SELECT 1 FROM game_sources gs WHERE gs.game_id = c.game_id AND gs.ownership_status = 'owned'))
);

UPDATE collection_entries
   SET status = 'backlog'
 WHERE status = 'wanted'
   AND EXISTS (SELECT 1 FROM game_sources gs WHERE gs.game_id = collection_entries.game_id AND gs.ownership_status = 'owned');
