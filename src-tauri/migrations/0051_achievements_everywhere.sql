-- Achievements everywhere, part A: RPCS3 trophies and RetroAchievements. Additive: new tables only.

-- RPCS3 on this PC: the folder it runs from (found or chosen) and whether its trophies are read.
-- Nothing in RPCS3's folders is ever written.
CREATE TABLE rpcs3_settings (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    folder TEXT CHECK (folder IS NULL OR length(folder) BETWEEN 3 AND 32768),
    enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    updated_at INTEGER NOT NULL CHECK (updated_at >= 0)
) STRICT;

-- Which RPCS3 trophy set (NPWRxxxxx_00) a library game is. A pick by the person always wins.
CREATE TABLE rpcs3_trophy_matches (
    game_id TEXT PRIMARY KEY REFERENCES games(id) ON DELETE RESTRICT,
    np_comm_id TEXT CHECK (np_comm_id IS NULL OR length(np_comm_id) BETWEEN 9 AND 16),
    method TEXT NOT NULL CHECK (method IN ('title_id', 'name', 'user', 'none')),
    matched_at INTEGER NOT NULL CHECK (matched_at >= 0),
    CHECK ((method = 'none') = (np_comm_id IS NULL))
) STRICT;

-- RetroAchievements: when the account was connected and last checked. The username and web API key
-- stay together in Windows Credential Manager, never here.
CREATE TABLE retro_achievements_account (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    connected_at INTEGER NOT NULL CHECK (connected_at >= 0),
    checked_at INTEGER CHECK (checked_at IS NULL OR checked_at >= 0)
) STRICT;

-- Which RetroAchievements game a library game is: by ROM hash, by name and system, or picked by the
-- person (always wins). 'none' remembers that nothing matched.
CREATE TABLE retro_achievements_matches (
    game_id TEXT PRIMARY KEY REFERENCES games(id) ON DELETE RESTRICT,
    ra_game_id INTEGER CHECK (ra_game_id IS NULL OR ra_game_id > 0),
    ra_title TEXT CHECK (ra_title IS NULL OR length(ra_title) BETWEEN 1 AND 512),
    console_id INTEGER CHECK (console_id IS NULL OR console_id > 0),
    method TEXT NOT NULL CHECK (method IN ('hash', 'name', 'user', 'none')),
    matched_at INTEGER NOT NULL CHECK (matched_at >= 0),
    CHECK ((method = 'none') = (ra_game_id IS NULL))
) STRICT;

-- RetroAchievements' list of games for one system, kept so matching never asks again for each game.
CREATE TABLE retro_achievements_game_lists (
    console_id INTEGER PRIMARY KEY CHECK (console_id > 0),
    games_json TEXT NOT NULL CHECK (length(games_json) <= 33554432),
    fetched_at INTEGER NOT NULL CHECK (fetched_at >= 0)
) STRICT;

-- A ROM's RetroAchievements hash, worked out once per file version.
CREATE TABLE retro_achievements_hashes (
    path_key TEXT PRIMARY KEY CHECK (length(path_key) BETWEEN 1 AND 32768),
    file_size INTEGER NOT NULL CHECK (file_size >= 0),
    modified_at INTEGER NOT NULL CHECK (modified_at >= 0),
    hash TEXT NOT NULL CHECK (length(hash) = 32),
    hashed_at INTEGER NOT NULL CHECK (hashed_at >= 0)
) STRICT;

-- What some sources say beyond a name and an unlock: a trophy's grade, points or XP, and a hardcore unlock.
CREATE TABLE achievement_item_extras (
    game_id TEXT NOT NULL CHECK (length(trim(game_id)) BETWEEN 1 AND 128),
    provider_id TEXT NOT NULL CHECK (length(trim(provider_id)) BETWEEN 1 AND 128),
    achievement_id TEXT NOT NULL CHECK (length(trim(achievement_id)) BETWEEN 1 AND 512),
    grade TEXT CHECK (grade IS NULL OR grade IN ('platinum', 'gold', 'silver', 'bronze')),
    points INTEGER CHECK (points IS NULL OR points BETWEEN 0 AND 100000),
    hardcore_unlocked_at INTEGER CHECK (hardcore_unlocked_at IS NULL OR hardcore_unlocked_at >= 0),
    observed_at INTEGER NOT NULL CHECK (observed_at >= 0),
    PRIMARY KEY (game_id, provider_id, achievement_id)
) STRICT;
