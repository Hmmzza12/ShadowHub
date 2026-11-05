-- Additive (5.6): TV mode's Home layout and Library style, and controller rumble. An empty
-- layout or style means "the theme's default" (D44: Obsidian Spotlight / Portrait grid, Aurora
-- Rows / Landscape rows). Part B's layouts are allowed now so no table rebuild is needed later.
ALTER TABLE couch_settings ADD COLUMN tv_layout TEXT
    CHECK (tv_layout IS NULL OR tv_layout IN ('spotlight', 'rows', 'inspector', 'shelf', 'wall'));
ALTER TABLE couch_settings ADD COLUMN tv_library_style TEXT
    CHECK (tv_library_style IS NULL OR tv_library_style IN ('portrait', 'landscape'));
ALTER TABLE couch_settings ADD COLUMN rumble INTEGER NOT NULL DEFAULT 1 CHECK (rumble IN (0, 1));
