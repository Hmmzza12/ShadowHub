-- Beta clean-up: save folders SHADOW HUB suggests after a scan. Nothing is backed up until the person approves a
-- folder; approving one makes an ordinary save profile. "Not now" is remembered here, by folder, so it holds when
-- games are merged or the library is read again.
CREATE TABLE save_suggestions_later (
    folder TEXT PRIMARY KEY CHECK (length(trim(folder)) BETWEEN 3 AND 32768),
    decided_at INTEGER NOT NULL CHECK (decided_at >= 0)
) STRICT;
