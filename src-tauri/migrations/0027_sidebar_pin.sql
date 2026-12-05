-- Additive (D53): the desktop sidebar is a slim icon rail; the full sidebar slides over the
-- content on hover or click. This is whether the person pinned it open (remembered on this PC).
ALTER TABLE ui_preferences ADD COLUMN sidebar_pinned INTEGER NOT NULL DEFAULT 0
    CHECK (sidebar_pinned IN (0, 1));
