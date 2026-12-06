-- Additive (D61): Aurora has two palettes, Graphite (dark) and Silver (light). Which one the person
-- uses on this PC; everyone who already uses Aurora gets Graphite.
ALTER TABLE ui_preferences ADD COLUMN aurora_palette TEXT NOT NULL DEFAULT 'graphite'
    CHECK (aurora_palette IN ('graphite', 'silver'));
