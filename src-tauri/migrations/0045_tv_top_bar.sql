-- D103: Shadow Mode's top bar ("icons": a centred row of icons that shows with L2 / R2 and folds away while you move
-- between games; "tabs": the text tabs) and the Spotlight layout's landscape focus (the focused tile opens to a
-- landscape picture). An empty top bar means "the theme's default" (Glass and Studio icons, Obsidian and Aurora tabs).
-- Additive and forward-only.
ALTER TABLE couch_settings ADD COLUMN tv_top_bar TEXT
    CHECK (tv_top_bar IS NULL OR tv_top_bar IN ('icons', 'tabs'));
ALTER TABLE couch_settings ADD COLUMN tv_landscape_focus INTEGER NOT NULL DEFAULT 1
    CHECK (tv_landscape_focus IN (0, 1));
