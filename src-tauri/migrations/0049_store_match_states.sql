-- What was decided about each game's Steam Store match, one row per game:
--   'auto'    matched on its own (the title is exactly the same), `confidence` says how sure;
--   'user'    the person chose the game; never changed on its own;
--   'none'    the person said it is not on Steam; never asked or looked up again;
--   'unsure'  something close was found: the game's page asks;
--   'nothing' nothing close was found; looked up again after a month.
-- Which Steam game it is stays in `art_matches` (linked = 1), written together with this row. A game with no row has
-- not been looked up yet; `searched_title` lets a renamed game be looked up again.
-- Additive and forward-only. `art_match_skips` (the older "Don't match this game") is read here once and no longer used.
CREATE TABLE store_match_states (
    game_id TEXT PRIMARY KEY CHECK (length(game_id) BETWEEN 1 AND 128),
    source TEXT NOT NULL CHECK (source IN ('auto', 'user', 'none', 'unsure', 'nothing')),
    confidence REAL CHECK (confidence IS NULL OR (confidence >= 0 AND confidence <= 1)),
    searched_title TEXT NOT NULL CHECK (length(searched_title) <= 4096),
    checked_at INTEGER NOT NULL CHECK (checked_at >= 0)
) STRICT;
CREATE INDEX ix_store_match_states_source ON store_match_states (source);

-- The year of a candidate, when Steam's page says it ("Is this Resident Evil 2 (2019)?").
ALTER TABLE art_matches ADD COLUMN release_year INTEGER
    CHECK (release_year IS NULL OR release_year BETWEEN 1950 AND 2100);

INSERT INTO store_match_states (game_id, source, confidence, searched_title, checked_at)
    SELECT m.game_id, 'user', NULL, g.title, m.updated_at
    FROM art_matches m JOIN games g ON g.id = m.game_id
    WHERE m.linked = 1 AND m.chosen = 1;
INSERT OR IGNORE INTO store_match_states (game_id, source, confidence, searched_title, checked_at)
    SELECT s.game_id, 'none', NULL, g.title, s.created_at
    FROM art_match_skips s JOIN games g ON g.id = s.game_id;
-- A game left out on purpose has no automatic match.
UPDATE art_matches SET linked = 0
    WHERE linked = 1 AND chosen = 0 AND game_id IN (SELECT game_id FROM store_match_states WHERE source = 'none');
-- An earlier automatic match is kept only where the title is the same. The others are looked up again.
INSERT OR IGNORE INTO store_match_states (game_id, source, confidence, searched_title, checked_at)
    SELECT m.game_id, 'auto', m.score, g.title, m.updated_at
    FROM art_matches m JOIN games g ON g.id = m.game_id
    WHERE m.linked = 1 AND m.chosen = 0 AND m.score >= 0.9999;
