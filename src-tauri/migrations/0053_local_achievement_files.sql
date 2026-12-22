-- Round A2: local achievement files (Settings › Advanced › Local achievement files). Only this app's own
-- tables are written here; the achievement files on this PC are only ever read.

-- The on/off switch (on by default) and when the files were last read.
CREATE TABLE achievement_file_settings (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    last_read_at INTEGER CHECK (last_read_at IS NULL OR last_read_at >= 0),
    updated_at INTEGER NOT NULL CHECK (updated_at >= 0)
) STRICT;

-- Folders the person added ("Add a folder…"): each holds one folder per Steam app number.
CREATE TABLE achievement_file_folders (
    path TEXT PRIMARY KEY CHECK (length(trim(path)) BETWEEN 3 AND 32768),
    added_at INTEGER NOT NULL CHECK (added_at >= 0)
) STRICT;
