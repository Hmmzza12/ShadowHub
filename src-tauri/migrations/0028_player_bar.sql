-- Additive (D56): Studio's player bar (the last game, Play, story progress and saves) can be
-- turned off in Settings > Appearance. On by default; only Studio shows it.
ALTER TABLE ui_preferences ADD COLUMN player_bar INTEGER NOT NULL DEFAULT 1
    CHECK (player_bar IN (0, 1));
