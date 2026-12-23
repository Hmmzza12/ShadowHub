-- Shadow Mode opens by itself when a controller is connected, and a game's trailer plays behind it after a moment.
-- Both are on until they are turned off. Additive and forward-only.
ALTER TABLE couch_settings ADD COLUMN open_on_connect INTEGER NOT NULL DEFAULT 1
    CHECK (open_on_connect IN (0, 1));
ALTER TABLE couch_settings ADD COLUMN background_trailers INTEGER NOT NULL DEFAULT 1
    CHECK (background_trailers IN (0, 1));
