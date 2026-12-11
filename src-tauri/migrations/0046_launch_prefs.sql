-- D104: the animation that plays when SHADOW HUB starts ("hexfold": Hex Fold → Star Bloom, "warp": Star Warp, or
-- "off"), whether it makes a sound, and whether the first-launch intro has been seen. The first launch of an
-- install plays the intro and never again; an install that already had its welcome counts as having seen it.
-- Someone who had turned the old start-up animation off keeps it off. Additive and forward-only.
CREATE TABLE launch_prefs (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    style TEXT NOT NULL DEFAULT 'hexfold' CHECK (style IN ('hexfold', 'warp', 'off')),
    sound INTEGER NOT NULL DEFAULT 1 CHECK (sound IN (0, 1)),
    intro_seen INTEGER NOT NULL DEFAULT 0 CHECK (intro_seen IN (0, 1))
) STRICT;
INSERT INTO launch_prefs (singleton, style, sound, intro_seen)
SELECT 1,
       CASE WHEN startup_animation = 0 THEN 'off' ELSE 'hexfold' END,
       1,
       CASE WHEN onboarding = 'done' THEN 1 ELSE 0 END
FROM ui_preferences WHERE singleton = 1;
INSERT OR IGNORE INTO launch_prefs (singleton) VALUES (1);
