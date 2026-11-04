-- Additive: the desktop library remembers its sort and the Installed toggle, per PC (not synced).
ALTER TABLE presentation_settings ADD COLUMN library_sort TEXT NOT NULL DEFAULT 'recent'
    CHECK (library_sort IN ('name', 'recent', 'added', 'playtime'));
ALTER TABLE presentation_settings ADD COLUMN library_installed_only INTEGER NOT NULL DEFAULT 0
    CHECK (library_installed_only IN (0, 1));
