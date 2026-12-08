-- D65 (Glass theme): which background Glass shows behind its frosted panels on the desktop ("art" is the
-- current game's own art, blurred once; "desktop" is Windows 11's Mica) and how much of it shows through
-- ("calm" is easier to read). Per PC, like the Aurora palette. TV mode always uses the game's art.
-- Profile: a one-line bio, up to 120 characters, shown under the name. Additive: nothing existing changes.
ALTER TABLE ui_preferences ADD COLUMN glass_background TEXT NOT NULL DEFAULT 'art'
    CHECK (glass_background IN ('art', 'desktop'));
ALTER TABLE ui_preferences ADD COLUMN glass_strength TEXT NOT NULL DEFAULT 'calm'
    CHECK (glass_strength IN ('calm', 'strong'));
ALTER TABLE user_profile ADD COLUMN bio TEXT CHECK (bio IS NULL OR length(bio) BETWEEN 1 AND 120);
