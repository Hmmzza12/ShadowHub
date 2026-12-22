-- "New version available": whether this PC wants to know, when it last looked, what it read, and the version
-- "Not now" was said to. This PC only: a library snapshot does not carry it.
CREATE TABLE version_notice (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    checked_at INTEGER,
    latest_version TEXT CHECK (length(latest_version) <= 64),
    latest_text TEXT NOT NULL DEFAULT '' CHECK (length(latest_text) <= 200),
    hidden_version TEXT CHECK (length(hidden_version) <= 64)
);
INSERT INTO version_notice (singleton) VALUES (1);
