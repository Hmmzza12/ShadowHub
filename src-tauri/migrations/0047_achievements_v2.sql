-- Round 3A, achievements v2. Additive: new tables only.

-- Achievements the person makes for a game that has no official list (shown as "Custom").
CREATE TABLE achievement_custom_definitions (
    game_id TEXT NOT NULL REFERENCES games(id) ON DELETE RESTRICT,
    achievement_id TEXT NOT NULL CHECK (length(trim(achievement_id)) BETWEEN 1 AND 64),
    display_name TEXT NOT NULL CHECK (length(trim(display_name)) BETWEEN 1 AND 120),
    description TEXT CHECK (description IS NULL OR length(description) <= 500),
    hidden INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0, 1)),
    icon_kind TEXT NOT NULL DEFAULT 'none' CHECK (icon_kind IN ('none', 'builtin', 'file')),
    icon_ref TEXT CHECK (icon_ref IS NULL OR length(icon_ref) BETWEEN 1 AND 256),
    position INTEGER NOT NULL CHECK (position >= 0),
    created_at INTEGER NOT NULL CHECK (created_at >= 0),
    updated_at INTEGER NOT NULL CHECK (updated_at >= created_at),
    PRIMARY KEY (game_id, achievement_id),
    CHECK ((icon_kind = 'none') = (icon_ref IS NULL))
) STRICT;
CREATE INDEX ix_achievement_custom_order ON achievement_custom_definitions(game_id, position);

-- Unlocks the person ticks: 'manual' for an official list they track by hand (a game bought elsewhere),
-- 'custom' for their own achievements. Never mixed with official evidence; kept when a game later syncs.
CREATE TABLE achievement_manual_unlocks (
    game_id TEXT NOT NULL REFERENCES games(id) ON DELETE RESTRICT,
    source TEXT NOT NULL CHECK (source IN ('manual', 'custom')),
    achievement_id TEXT NOT NULL CHECK (length(trim(achievement_id)) BETWEEN 1 AND 512),
    unlocked_at INTEGER NOT NULL CHECK (unlocked_at >= 0),
    created_at INTEGER NOT NULL CHECK (created_at >= 0),
    updated_at INTEGER NOT NULL CHECK (updated_at >= created_at),
    PRIMARY KEY (game_id, source, achievement_id)
) STRICT;

-- Unlocks already announced with a toast, whichever provider saw them first: each shows once.
CREATE TABLE achievement_unlock_notices (
    game_id TEXT NOT NULL CHECK (length(trim(game_id)) BETWEEN 1 AND 128),
    achievement_id TEXT NOT NULL CHECK (length(trim(achievement_id)) BETWEEN 1 AND 512),
    notified_at INTEGER NOT NULL CHECK (notified_at >= 0),
    PRIMARY KEY (game_id, achievement_id)
) STRICT;
-- Everything unlocked before this version counts as already announced.
INSERT OR IGNORE INTO achievement_unlock_notices(game_id, achievement_id, notified_at)
    SELECT game_id, achievement_id, MAX(observed_at) FROM achievement_observations
    WHERE unlock_state = 'unlocked' GROUP BY game_id, achievement_id;

-- What each game shows, as the achievement service last worked it out (its chosen list, merged unlock
-- times, manual or custom ticks). Library tiles, the profile and stats read this when it is there.
CREATE TABLE achievement_game_summary (
    game_id TEXT PRIMARY KEY REFERENCES games(id) ON DELETE RESTRICT,
    source TEXT NOT NULL CHECK (source IN ('official', 'local', 'manual', 'custom')),
    total INTEGER NOT NULL CHECK (total >= 0),
    unlocked INTEGER NOT NULL CHECK (unlocked >= 0 AND unlocked <= total),
    updated_at INTEGER NOT NULL CHECK (updated_at >= 0)
) STRICT;

-- Per-PC achievement settings: which Steam account's own files are read (NULL: the most recent login).
CREATE TABLE achievement_settings (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    steam_account_id INTEGER CHECK (steam_account_id IS NULL OR steam_account_id > 0),
    -- Whose files were read last: when it changes, what was read from them is read again.
    files_account_id INTEGER CHECK (files_account_id IS NULL OR files_account_id > 0),
    updated_at INTEGER NOT NULL CHECK (updated_at >= 0)
) STRICT;
