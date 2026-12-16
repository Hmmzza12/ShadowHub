-- Round 3C, artwork picker v2. Additive: new tables only.

-- Wide (landscape) and Square art, kinds the artwork table does not list: one per game and kind, always
-- the person's own pick. Wide drives Aurora's landscape cards; Square the profile's favourite games.
CREATE TABLE artwork_variants (
    game_id TEXT NOT NULL REFERENCES games(id) ON DELETE RESTRICT,
    kind TEXT NOT NULL CHECK (kind IN ('wide', 'square')),
    relative_path TEXT NOT NULL CHECK (length(relative_path) BETWEEN 1 AND 256),
    source_url TEXT NOT NULL CHECK (length(source_url) BETWEEN 1 AND 4096),
    attribution TEXT NOT NULL CHECK (length(attribution) BETWEEN 1 AND 2048),
    updated_at INTEGER NOT NULL CHECK (updated_at >= 0),
    PRIMARY KEY (game_id, kind)
) STRICT;

-- Where a picked picture came from on SteamGridDB: its image, the artist and the original address, and
-- the animated original when it moves (the static picture stays in the normal artwork tables).
CREATE TABLE artwork_credits (
    game_id TEXT NOT NULL REFERENCES games(id) ON DELETE RESTRICT,
    kind TEXT NOT NULL CHECK (kind IN ('cover', 'hero', 'logo', 'icon', 'wide', 'square')),
    source TEXT NOT NULL CHECK (source IN ('steamgriddb')),
    image_id INTEGER NOT NULL CHECK (image_id > 0),
    artist_name TEXT CHECK (artist_name IS NULL OR length(artist_name) BETWEEN 1 AND 128),
    artist_id TEXT CHECK (artist_id IS NULL OR length(artist_id) BETWEEN 1 AND 32),
    original_url TEXT NOT NULL CHECK (length(original_url) BETWEEN 1 AND 4096),
    animated_path TEXT CHECK (animated_path IS NULL OR length(animated_path) BETWEEN 1 AND 256),
    applied_at INTEGER NOT NULL CHECK (applied_at >= 0),
    PRIMARY KEY (game_id, kind)
) STRICT;

-- Artwork preferences on this PC: when animated art moves, and which community images the picker shows.
-- Images flagged for epilepsy stay hidden unless explicitly turned on.
CREATE TABLE artwork_preferences (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    animated TEXT NOT NULL DEFAULT 'hover' CHECK (animated IN ('always', 'hover', 'never')),
    show_nsfw INTEGER NOT NULL DEFAULT 0 CHECK (show_nsfw IN (0, 1)),
    show_humor INTEGER NOT NULL DEFAULT 0 CHECK (show_humor IN (0, 1)),
    show_epilepsy INTEGER NOT NULL DEFAULT 0 CHECK (show_epilepsy IN (0, 1)),
    updated_at INTEGER NOT NULL CHECK (updated_at >= 0)
) STRICT;
INSERT OR IGNORE INTO artwork_preferences (singleton, updated_at) VALUES (1, 0);
