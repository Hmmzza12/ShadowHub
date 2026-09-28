-- Phase 5 presentation preferences. Game/library facts remain unaffected.
CREATE TABLE presentation_settings (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    theme_id TEXT NOT NULL CHECK (length(theme_id) BETWEEN 1 AND 64),
    library_layout TEXT NOT NULL CHECK (library_layout IN ('cover_grid','detailed_list','compact_list')),
    tile_size INTEGER NOT NULL CHECK (tile_size BETWEEN 120 AND 280),
    reduce_motion INTEGER NOT NULL CHECK (reduce_motion IN (0,1)),
    updated_at INTEGER NOT NULL CHECK (updated_at >= 0)
) STRICT;

INSERT INTO presentation_settings
    (singleton, theme_id, library_layout, tile_size, reduce_motion, updated_at)
VALUES (1, 'shadow-dark', 'cover_grid', 180, 0, 0);
