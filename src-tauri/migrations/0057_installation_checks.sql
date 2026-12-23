-- Whether an installed copy was still there when it was last looked at (at start, when the window is used
-- again, after a scan and when Play is pressed). "away" is a drive that is not connected, which is never the
-- same as uninstalled; `volume` is that drive's serial number, so another drive under the same letter is not
-- taken for it. This PC only: a library snapshot does not carry it.
CREATE TABLE installation_checks (
    installation_id TEXT PRIMARY KEY REFERENCES installations(id) ON UPDATE CASCADE ON DELETE CASCADE,
    presence TEXT NOT NULL CHECK (presence IN ('present', 'gone', 'away', 'unknown')),
    volume INTEGER,
    checked_at INTEGER NOT NULL
) STRICT;
