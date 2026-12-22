-- Beta clean-up: a game's own logo in place of its name (Settings › Appearance), on until turned off.
ALTER TABLE ui_preferences
    ADD COLUMN game_logos INTEGER NOT NULL DEFAULT 1 CHECK (game_logos IN (0, 1));
