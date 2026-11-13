-- Additive (5.7 owner fix): "Remove from library" keeps a removed game hidden so rescans do not
-- bring it back; this table marks those games so the "Hidden games" list shows only games the user
-- hid, never ones they removed. A game leaves the table when Undo or + Add brings it back.
CREATE TABLE removed_games (
    game_id TEXT PRIMARY KEY REFERENCES games(id) ON DELETE RESTRICT,
    removed_at INTEGER NOT NULL CHECK (removed_at >= 0)
) STRICT;

-- Games removed before this table existed: hidden, with a games-added-by-you source whose entry
-- is gone.
INSERT INTO removed_games (game_id, removed_at)
SELECT c.game_id, c.updated_at
FROM collection_entries c
WHERE c.hidden = 1
  AND EXISTS (
      SELECT 1 FROM game_sources gs
      WHERE gs.game_id = c.game_id
        AND gs.source_instance_id = 'manual-local'
        AND NOT EXISTS (SELECT 1 FROM manual_games m WHERE m.program = gs.external_id)
  );
