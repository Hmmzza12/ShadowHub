-- D66 / D68 (round 4): whether the short SHADOW HUB logo plays every time the app starts (on by default;
-- the first-launch logo of the welcome is separate), and whether library tiles are "clean" (cover art only)
-- or "detailed" (a slim strip under the art with play time and achievements). Per PC; additive.
ALTER TABLE ui_preferences ADD COLUMN startup_animation INTEGER NOT NULL DEFAULT 1
    CHECK (startup_animation IN (0, 1));
ALTER TABLE ui_preferences ADD COLUMN library_tiles TEXT NOT NULL DEFAULT 'clean'
    CHECK (library_tiles IN ('clean', 'detailed'));
