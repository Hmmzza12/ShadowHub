-- Fix round after the second owner test of beta.2, item 3: the person's own profile, local to this PC and free
-- (a name, a round picture, a banner, up to three pinned games). It is never uploaded, never part of a
-- diagnostics file, and needs no account. The picture and the banner are either a file the person chose
-- (kept in the picture cache) or a live reference to a game's own art, which follows the library. Game
-- references are plain ids, not foreign keys, so a merge, a split or a restore of the library cannot be blocked
-- by them (a merge moves them to the surviving game). Additive: nothing existing changes.
CREATE TABLE user_profile (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    display_name TEXT CHECK (display_name IS NULL OR length(display_name) BETWEEN 1 AND 32),
    avatar_kind TEXT NOT NULL DEFAULT 'initials'
        CHECK (avatar_kind IN ('initials', 'image', 'game_icon', 'game_cover')),
    avatar_color TEXT NOT NULL DEFAULT 'accent'
        CHECK (avatar_color IN ('accent', 'saves', 'warning', 'problems', 'neutral')),
    avatar_game_id TEXT CHECK (avatar_game_id IS NULL OR length(avatar_game_id) BETWEEN 1 AND 128),
    avatar_image TEXT CHECK (avatar_image IS NULL OR length(avatar_image) BETWEEN 1 AND 256),
    banner_kind TEXT NOT NULL DEFAULT 'none' CHECK (banner_kind IN ('none', 'game', 'image')),
    banner_game_id TEXT CHECK (banner_game_id IS NULL OR length(banner_game_id) BETWEEN 1 AND 128),
    banner_image TEXT CHECK (banner_image IS NULL OR length(banner_image) BETWEEN 1 AND 256),
    version INTEGER NOT NULL DEFAULT 0 CHECK (version >= 0),
    updated_at INTEGER NOT NULL DEFAULT 0 CHECK (updated_at >= 0),
    CHECK ((avatar_kind IN ('game_icon', 'game_cover')) = (avatar_game_id IS NOT NULL)),
    CHECK ((avatar_kind = 'image') = (avatar_image IS NOT NULL)),
    CHECK ((banner_kind = 'game') = (banner_game_id IS NOT NULL)),
    CHECK ((banner_kind = 'image') = (banner_image IS NOT NULL))
) STRICT;

INSERT INTO user_profile (singleton) VALUES (1);

CREATE TABLE profile_showcase (
    position INTEGER PRIMARY KEY CHECK (position BETWEEN 0 AND 2),
    game_id TEXT NOT NULL UNIQUE CHECK (length(game_id) BETWEEN 1 AND 128)
) STRICT;
